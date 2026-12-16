// ctxc mcp — serve .ctx/ to agents over the Model Context Protocol (stdio).
//
// Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout (MCP stdio
// transport). stdout is the protocol channel: nothing else may be written
// there, which is why every diagnostic in this module goes into a JSON-RPC
// response instead of console output.
//
// Zero dependencies: the protocol surface we need (initialize, ping, tools,
// resources) is small enough to implement directly.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { loadIndex, search, formatText } from './ask.js';
import { querySymbols, formatSymbolsText } from './symbols.js';
import { graphFromIndex, graphToJson } from './graph.js';
import { runCheck } from './check.js';
import { CTXC_VERSION } from './build.js';

export const MCP_PROTOCOL_VERSION = '2025-06-18';
// Newest first. We negotiate by echoing a supported requested version and
// falling back to the newest one we implement otherwise.
export const MCP_SUPPORTED_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const SERVER_NAME = 'ctxc';

class McpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

// The artifacts this server exposes as MCP resources. `id` is both the file
// name under .ctx/ (except `graph`, which is derived) and the tools/call
// artifact name.
const ARTIFACTS = [
  {
    id: 'MAP.md',
    uri: 'ctxc://MAP.md',
    name: 'Architecture map',
    mimeType: 'text/markdown',
    description: 'Architecture, entry points, hotspots and test topology.',
  },
  {
    id: 'conventions.md',
    uri: 'ctxc://conventions.md',
    name: 'Detected conventions',
    mimeType: 'text/markdown',
    description: 'Commit style, test layout, lint/format and naming conventions.',
  },
  {
    id: 'glossary.md',
    uri: 'ctxc://glossary.md',
    name: 'Domain glossary',
    mimeType: 'text/markdown',
    description: 'Domain terms mined from identifiers, strings and docs.',
  },
  {
    id: 'graph',
    uri: 'ctxc://graph',
    name: 'Import graph',
    mimeType: 'application/json',
    description: 'Resolved module import graph as JSON ({nodes, edges}).',
  },
];
const artifactById = new Map(ARTIFACTS.map((a) => [a.id, a]));
const ARTIFACT_NAMES = ARTIFACTS.map((a) => a.id);

const TOOLS = [
  {
    name: 'ask',
    description:
      'Rank indexed symbols against a natural-language query (BM25 over name, signature and doc). ' +
      'Use it for "where is X handled?" questions.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural-language or keyword query.' },
        top: { type: 'integer', minimum: 1, description: 'Maximum results (default 8).' },
        kind: {
          type: 'string',
          description: 'Only return this symbol kind (function, method, class, ...).',
        },
        scope: {
          type: 'string',
          description: 'Glob limiting results to matching paths, e.g. "src/**".',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'symbols',
    description: 'List or substring-filter indexed symbols directly (no ranking).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring matched against name, path, signature.' },
        kind: { type: 'string', description: 'Only return this symbol kind.' },
        top: { type: 'integer', minimum: 1, description: 'Maximum rows.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'artifact',
    description:
      'Read a generated context artifact: MAP.md, conventions.md, glossary.md, or graph ' +
      '(resolved import graph as JSON).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', enum: ARTIFACT_NAMES, description: 'Artifact to read.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'check',
    description: 'Verify .ctx/ is up to date with the working tree (same as `ctxc check`).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

function optionalString(args, key) {
  const value = args[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new McpError(-32602, `"${key}" must be a string`);
  return value.trim() ? value.trim() : null;
}

function requiredString(args, key) {
  const value = optionalString(args, key);
  if (!value) throw new McpError(-32602, `"${key}" is required`);
  return value;
}

function optionalPositiveInt(args, key) {
  const value = args[key];
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 1) {
    throw new McpError(-32602, `"${key}" must be a positive integer`);
  }
  return value;
}

/**
 * Create a protocol handler bound to one repository root.
 * Returns { root, outDir, handle(message) -> Promise<response|null> }.
 * Notifications (messages without an id) resolve to null: JSON-RPC forbids
 * responding to them.
 */
export function createMcpServer({ root = process.cwd(), outDir = '.ctx' } = {}) {
  const absRoot = resolve(root);
  const outAbs = resolve(absRoot, outDir);

  async function readIndex() {
    let text;
    try {
      text = await readFile(resolve(outAbs, 'symbols.json'), 'utf8');
    } catch {
      throw new Error(`no ${outDir}/symbols.json found — run \`ctxc build\` first`);
    }
    try {
      return loadIndex(text);
    } catch (e) {
      throw new Error(`invalid ${outDir}/symbols.json (${(e && e.message) || e}) — run \`ctxc build\` again`);
    }
  }

  async function readArtifact(id) {
    if (id === 'graph') return graphToJson(graphFromIndex(await readIndex()));
    try {
      return await readFile(resolve(outAbs, id), 'utf8');
    } catch {
      throw new Error(`no ${outDir}/${id} found — run \`ctxc build\` first`);
    }
  }

  const toolHandlers = {
    async ask(args) {
      const query = requiredString(args, 'query');
      const top = optionalPositiveInt(args, 'top');
      const kind = optionalString(args, 'kind');
      const scope = optionalString(args, 'scope');
      const index = await readIndex();
      return formatText(search(index, query, { top: top ?? 8, kind, scope }));
    },
    async symbols(args) {
      const query = optionalString(args, 'query') || '';
      const kind = optionalString(args, 'kind');
      const top = optionalPositiveInt(args, 'top');
      const index = await readIndex();
      return formatSymbolsText(querySymbols(index, query, { kind, top }));
    },
    async artifact(args) {
      const name = requiredString(args, 'name');
      if (!artifactById.has(name)) {
        throw new McpError(
          -32602,
          `unknown artifact "${name}" (expected ${ARTIFACT_NAMES.join(', ')})`
        );
      }
      return readArtifact(name);
    },
    async check() {
      const result = await runCheck({ root: absRoot, outDir });
      return `${result.message}\nexit code: ${result.code}`;
    },
  };

  async function callTool(params) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      throw new McpError(-32602, 'tools/call requires params.name');
    }
    const { name } = params;
    const args = params.arguments === undefined ? {} : params.arguments;
    if (typeof name !== 'string') throw new McpError(-32602, 'tools/call requires a tool name');
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      throw new McpError(-32602, 'tool arguments must be an object');
    }
    const handler = toolHandlers[name];
    if (!handler) throw new McpError(-32602, `unknown tool: ${name}`);
    try {
      return { content: [{ type: 'text', text: await handler(args) }] };
    } catch (e) {
      // Argument/schema violations are protocol errors; runtime failures
      // (missing .ctx/, unreadable artifact) are tool errors the agent can act on.
      if (e instanceof McpError) throw e;
      return {
        content: [{ type: 'text', text: (e && e.message) || String(e) }],
        isError: true,
      };
    }
  }

  function initializeResult(params) {
    const requested = params && typeof params.protocolVersion === 'string' ? params.protocolVersion : null;
    const protocolVersion = MCP_SUPPORTED_VERSIONS.includes(requested)
      ? requested
      : MCP_PROTOCOL_VERSION;
    return {
      protocolVersion,
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: SERVER_NAME, version: CTXC_VERSION },
      instructions:
        `Query the compiled context of this repository. Artifacts live in ${outDir}/; ` +
        'run `ctxc build` first and rebuild when the tree changes.',
    };
  }

  async function handle(message) {
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      return rpcError(null, -32600, 'Invalid Request');
    }
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    // An explicit `id: undefined` still counts as a request, but must not
    // serialize to a response without an id field.
    const id = hasId && message.id !== undefined ? message.id : null;
    const method = message.method;
    if (typeof method !== 'string') {
      return hasId ? rpcError(id, -32600, 'Invalid Request: method must be a string') : null;
    }
    const params = message.params;
    let response;
    try {
      switch (method) {
        case 'initialize':
          response = rpcResult(id, initializeResult(params));
          break;
        case 'notifications/initialized':
          response = rpcResult(id, {});
          break;
        case 'ping':
          response = rpcResult(id, {});
          break;
        case 'tools/list':
          response = rpcResult(id, { tools: TOOLS });
          break;
        case 'tools/call':
          response = rpcResult(id, await callTool(params));
          break;
        case 'resources/list':
          response = rpcResult(id, {
            resources: ARTIFACTS.map(({ uri, name, description, mimeType }) => ({
              uri,
              name,
              description,
              mimeType,
            })),
          });
          break;
        case 'resources/read': {
          const uri = params && params.uri;
          if (typeof uri !== 'string') {
            throw new McpError(-32602, 'resources/read requires a "uri" string');
          }
          const artifact = ARTIFACTS.find((a) => a.uri === uri);
          if (!artifact) throw new McpError(-32002, `Resource not found: ${uri}`);
          let text;
          try {
            text = await readArtifact(artifact.id);
          } catch (e) {
            // The URI is valid but .ctx/ is missing or stale: report it as an
            // unavailable resource with the build hint, not an internal error.
            throw new McpError(-32002, e.message);
          }
          response = rpcResult(id, {
            contents: [{ uri, mimeType: artifact.mimeType, text }],
          });
          break;
        }
        default:
          response = rpcError(id, -32601, `Method not found: ${method}`);
      }
    } catch (e) {
      response =
        e instanceof McpError
          ? rpcError(id, e.code, e.message)
          : rpcError(id, -32603, `Internal error: ${(e && e.message) || e}`);
    }
    return hasId ? response : null;
  }

  return { root: absRoot, outDir, handle };
}

/**
 * Pump newline-delimited JSON-RPC from `input` to `output` until EOF.
 * Supports JSON-RPC batches (arrays); notifications produce no output.
 */
export async function serveMcp({ input = process.stdin, output = process.stdout, server }) {
  const write = (message) => output.write(JSON.stringify(message) + '\n');
  const lines = createInterface({ input, crlfDelay: Infinity });

  for await (const line of lines) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      write(rpcError(null, -32700, 'Parse error'));
      continue;
    }
    if (Array.isArray(message)) {
      if (message.length === 0) {
        write(rpcError(null, -32600, 'Invalid Request'));
        continue;
      }
      const responses = [];
      for (const item of message) {
        const response = Array.isArray(item)
          ? rpcError(null, -32600, 'Invalid Request')
          : await server.handle(item);
        if (response) responses.push(response);
      }
      if (responses.length) write(responses);
      continue;
    }
    const response = await server.handle(message);
    if (response) write(response);
  }
}
