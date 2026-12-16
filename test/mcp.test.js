// ctxc mcp — JSON-RPC protocol surface, tools, resources and stdio transport.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { runBuild } from '../src/build.js';
import { main } from '../src/cli.js';
import { createMcpServer, serveMcp, MCP_PROTOCOL_VERSION } from '../src/mcp.js';
import { tempRepo, tempDir, cleanup, makeIO } from './helpers.js';

// Fake git runner: never spawns a process from tests.
const fakeExec = async () => ({ code: 1, stdout: '', stderr: 'git unavailable in tests' });

async function builtRepo(t, outDir = '.ctx') {
  const repo = await tempRepo('mini-repo');
  t.after(() => cleanup(repo));
  const result = await runBuild({ root: repo, outDir, exec: fakeExec });
  assert.equal(result.code, 0, `fixture build should be clean: ${result.warnings.join('; ')}`);
  return repo;
}

function rpc(id, method, params) {
  const message = { jsonrpc: '2.0', id, method };
  if (params !== undefined) message.params = params;
  return message;
}

function textOf(response) {
  assert.ok(response.result, JSON.stringify(response));
  assert.equal(response.result.isError, undefined, JSON.stringify(response.result));
  return response.result.content[0].text;
}

test('initialize negotiates a supported protocol version and advertises tools/resources', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(
    rpc(1, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '0.0.0' },
    })
  );
  assert.equal(response.jsonrpc, '2.0');
  assert.equal(response.id, 1);
  assert.equal(response.result.protocolVersion, '2025-03-26');
  assert.deepEqual(response.result.capabilities, { tools: {}, resources: {} });
  assert.equal(response.result.serverInfo.name, 'ctxc');
  assert.equal(typeof response.result.serverInfo.version, 'string');
  assert.match(response.result.instructions, /\.ctx\//);
});

test('initialize falls back to the newest supported version for an unknown request', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(rpc(1, 'initialize', { protocolVersion: '1999-01-01' }));
  assert.equal(response.result.protocolVersion, MCP_PROTOCOL_VERSION);
});

test('notifications get no response; ping answers when it has an id', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'ping' }), null);
  const pong = await server.handle(rpc(0, 'ping'));
  assert.deepEqual(pong, { jsonrpc: '2.0', id: 0, result: {} });
});

test('unknown methods return JSON-RPC method-not-found', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(rpc(9, 'does/not/exist'));
  assert.equal(response.id, 9);
  assert.equal(response.error.code, -32601);
  assert.match(response.error.message, /Method not found/);
});

test('tools/list advertises ask, symbols, artifact and check with object schemas', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(rpc(1, 'tools/list'));
  const tools = response.result.tools;
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['ask', 'symbols', 'artifact', 'check']
  );
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 10);
  }
  const ask = tools.find((tool) => tool.name === 'ask');
  assert.deepEqual(ask.inputSchema.required, ['query']);
});

test('ask tool ranks matching symbols from the built context', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(
    rpc(2, 'tools/call', { name: 'ask', arguments: { query: 'refresh token', top: 3 } })
  );
  const text = textOf(response);
  assert.match(text, /refreshToken/);
  assert.match(text, /src\/auth\/refresh\.js/);
});

test('ask tool honors kind and top filters', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(
    rpc(1, 'tools/call', {
      name: 'ask',
      arguments: { query: 'refresh', kind: 'function', top: 1 },
    })
  );
  const text = textOf(response);
  assert.match(text, /^1\./m);
  assert.doesNotMatch(text, /^2\./m);
  assert.match(text, /function/);
});

test('symbols tool filters by kind and substring', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(
    rpc(1, 'tools/call', { name: 'symbols', arguments: { query: 'width', kind: 'const' } })
  );
  const text = textOf(response);
  assert.match(text, /DEFAULT_WIDTH/);
  assert.doesNotMatch(text, /refreshToken/);
});

test('artifact tool reads MAP.md and the derived graph', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });

  const map = textOf(
    await server.handle(rpc(1, 'tools/call', { name: 'artifact', arguments: { name: 'MAP.md' } }))
  );
  assert.ok(map.startsWith('# MAP'), 'MAP.md artifact');

  const graph = JSON.parse(
    textOf(
      await server.handle(rpc(2, 'tools/call', { name: 'artifact', arguments: { name: 'graph' } }))
    )
  );
  assert.ok(graph.nodes.some((node) => node.id === 'src/index.js'));
  assert.ok(graph.edges.some((edge) => edge.from === 'src/index.js' && edge.to === 'src/util.js'));
});

test('check tool reports freshness with the exit code', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(
    rpc(1, 'tools/call', { name: 'check', arguments: {} })
  );
  const text = textOf(response);
  assert.match(text, /up to date/);
  assert.match(text, /exit code: 0/);
});

test('mcp honors a custom out dir', async (t) => {
  const repo = await builtRepo(t, 'build-ctx');
  const server = createMcpServer({ root: repo, outDir: 'build-ctx' });
  const response = await server.handle(
    rpc(1, 'tools/call', { name: 'ask', arguments: { query: 'slugify' } })
  );
  assert.match(textOf(response), /slugify/);
});

test('tools/call without a build returns a tool error, not a protocol error', async (t) => {
  const dir = await tempDir('ctxc-mcp-empty-');
  t.after(() => cleanup(dir));
  const server = createMcpServer({ root: dir });
  const response = await server.handle(
    rpc(1, 'tools/call', { name: 'ask', arguments: { query: 'auth' } })
  );
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /run `ctxc build` first/);
});

test('tools/call rejects unknown tools and invalid arguments with -32602', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });

  const unknown = await server.handle(
    rpc(1, 'tools/call', { name: 'no-such-tool', arguments: {} })
  );
  assert.equal(unknown.error.code, -32602);

  const missingQuery = await server.handle(
    rpc(2, 'tools/call', { name: 'ask', arguments: {} })
  );
  assert.equal(missingQuery.error.code, -32602);

  const badTop = await server.handle(
    rpc(3, 'tools/call', { name: 'ask', arguments: { query: 'x', top: 0 } })
  );
  assert.equal(badTop.error.code, -32602);

  const noName = await server.handle(rpc(4, 'tools/call', { arguments: {} }));
  assert.equal(noName.error.code, -32602);
});

test('resources/list and resources/read expose the context artifacts', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });

  const list = await server.handle(rpc(1, 'resources/list'));
  const resources = list.result.resources;
  assert.deepEqual(
    resources.map((resource) => resource.uri),
    ['ctxc://MAP.md', 'ctxc://conventions.md', 'ctxc://glossary.md', 'ctxc://graph']
  );
  for (const resource of resources) {
    assert.equal(typeof resource.name, 'string');
    assert.equal(typeof resource.mimeType, 'string');
  }

  const read = await server.handle(
    rpc(2, 'resources/read', { uri: 'ctxc://MAP.md' })
  );
  assert.equal(read.result.contents[0].uri, 'ctxc://MAP.md');
  assert.equal(read.result.contents[0].mimeType, 'text/markdown');
  assert.ok(read.result.contents[0].text.startsWith('# MAP'));
});

test('resources/read returns the import graph as JSON', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(rpc(1, 'resources/read', { uri: 'ctxc://graph' }));
  const content = response.result.contents[0];
  assert.equal(content.mimeType, 'application/json');
  const graph = JSON.parse(content.text);
  assert.ok(Array.isArray(graph.nodes));
  assert.ok(Array.isArray(graph.edges));
});

test('resources/read rejects unknown URIs with -32002', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const response = await server.handle(rpc(1, 'resources/read', { uri: 'ctxc://nope' }));
  assert.equal(response.error.code, -32002);
  assert.match(response.error.message, /Resource not found/);
});

test('resources/read before a build reports the missing .ctx with a build hint', async (t) => {
  const dir = await tempDir('ctxc-mcp-res-');
  t.after(() => cleanup(dir));
  const server = createMcpServer({ root: dir });
  const response = await server.handle(rpc(1, 'resources/read', { uri: 'ctxc://MAP.md' }));
  assert.equal(response.error.code, -32002);
  assert.match(response.error.message, /run `ctxc build` first/);
});

test('stdio transport handles lines, parse errors and batches', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const input = new PassThrough();
  const output = new PassThrough();
  let received = '';
  output.on('data', (chunk) => {
    received += chunk;
  });

  const pump = serveMcp({ input, output, server });
  const lines = [
    JSON.stringify(rpc(1, 'ping')),
    'this is not json',
    '',
    JSON.stringify([
      rpc(2, 'ping'),
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ]),
    JSON.stringify(rpc(3, 'bogus')),
  ];
  input.end(lines.join('\n') + '\n');
  await pump;

  const messages = received.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(messages.length, 4);
  assert.deepEqual(messages[0], { jsonrpc: '2.0', id: 1, result: {} });
  assert.equal(messages[1].error.code, -32700);
  assert.ok(Array.isArray(messages[2]), 'batch response is an array');
  assert.deepEqual(messages[2], [{ jsonrpc: '2.0', id: 2, result: {} }]);
  assert.equal(messages[3].error.code, -32601);
});

test('stdio transport rejects an empty batch', async (t) => {
  const repo = await builtRepo(t);
  const server = createMcpServer({ root: repo });
  const input = new PassThrough();
  const output = new PassThrough();
  let received = '';
  output.on('data', (chunk) => {
    received += chunk;
  });
  const pump = serveMcp({ input, output, server });
  input.end('[]\n');
  await pump;
  const message = JSON.parse(received.trim());
  assert.equal(message.error.code, -32600);
});

test('cli: mcp --help prints usage without starting the transport', async (t) => {
  const dir = await tempDir('ctxc-mcp-cli-');
  t.after(() => cleanup(dir));
  const env = makeIO(dir);
  assert.equal(await main(['mcp', '--help'], env), 0);
  assert.match(env.out.text, /usage: ctxc mcp/);
  assert.match(env.out.text, /stdio/);
});
