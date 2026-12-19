#!/usr/bin/env node
// ctxc — the context compiler. Zero-dependency CLI.
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, rm, access } from 'node:fs/promises';
import { runBuild, CTXC_VERSION } from './build.js';
import { runCheck } from './check.js';
import { loadIndex, search, formatText, formatJson } from './ask.js';
import { querySymbols, formatSymbolsText, formatSymbolsJson } from './symbols.js';
import { graphFromIndex, graphToJson, graphToDot } from './graph.js';
import { startWatch, defaultWatcherFactory } from './watch.js';
import { createMcpServer, serveMcp } from './mcp.js';

export class UsageError extends Error {}

const HELP = `ctxc ${CTXC_VERSION} — the context compiler

Turn a repository into a compact, agent-ready map under .ctx/.

Usage:
  ctxc build [path]              build/refresh .ctx/
      --out <dir>                output dir (default: .ctx)
      --exclude <glob>           repeatable; merged with .ctxignore
      --quiet                    no stdout on success
      --format human|json        progress output (default: human)
  ctxc check [path]              CI mode: exit 1 if .ctx/ is stale
      --out <dir> · --exclude <glob>   same semantics as build
  ctxc ask <query...>            retrieval over .ctx/symbols.json
      --top <n>                  max results (default: 8)
      --kind <kind>              filter by symbol kind
      --scope <glob>             limit search to paths
      --format text|json         output format (default: text)
  ctxc symbols [query]           list/query symbols directly
      --kind <kind>              filter by symbol kind
      --top <n>                  limit rows
      --format text|json
  ctxc export <artifact>         dump MAP | conventions | glossary | graph to stdout
      --format json|dot         export graph format (default: json)
  ctxc stats [path]              summarize the last build from .ctx/manifest.json
      --out <dir>                output dir (default: .ctx)
      --format human|json        output format (default: human)
  ctxc watch [path]              rebuild on change (debounced)
      --out <dir>                output dir (default: .ctx)
      --debounce <ms>            debounce window (default: 250)
  ctxc mcp [path]                serve .ctx/ over MCP for agents (stdio)
      --out <dir>                output dir (default: .ctx)
      --stdio                    stdio transport (default, and the only one)
  ctxc clean [path]              remove <path>/.ctx/
      --out <dir>                output dir (default: .ctx)
  ctxc version                   print version
  ctxc help                      show this help

Exit codes: 0 success · 1 stale/check-failed · 2 usage error · 3 partial build`;

function getFlags(rest, known) {
  const out = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--') {
      out._.push(...rest.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      let name = a.slice(2);
      let value;
      const eq = name.indexOf('=');
      if (eq >= 0) {
        value = name.slice(eq + 1);
        name = name.slice(0, eq);
      }
      const type = known[name];
      if (!type) throw new UsageError(`unknown option --${name}`);
      if (type === 'bool') {
        out[name] = value === undefined ? true : value !== 'false';
      } else {
        if (value === undefined) {
          // Lookahead guard: `ctxc symbols --top --format json` used to eat
          // "--format" as the value of --top, then fail on "json" as an
          // unknown positional — a confusing trail for a simple typo.
          const next = rest[i + 1];
          if (next === undefined || next.startsWith('--')) {
            throw new UsageError(`option --${name} requires a value`);
          }
          value = rest[++i];
        }
        if (!out[name]) out[name] = [];
        out[name].push(value);
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function first(flag) {
  return Array.isArray(flag) ? flag[0] : flag;
}

// --top must be a positive integer: parseInt(...) || 8 silently turned
// "--top 0" (and NaN) into the default, hiding the typo entirely.
function parseTop(raw, dflt) {
  if (raw === undefined) return dflt;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`--top must be a positive integer (got "${raw}")`);
  return n;
}

async function pathExists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function loadIndexFrom(cwd, outDir) {
  const p = resolve(cwd, outDir, 'symbols.json');
  let text;
  try {
    text = await readFile(p, 'utf8');
  } catch {
    // exit 3 (missing/partial build), consistent with `export graph`
    throw Object.assign(new Error(`no ${outDir}/symbols.json found — run \`ctxc build\` first`), {
      exitCode: 3,
    });
  }
  return loadIndex(text);
}

const ARTIFACTS = { map: 'MAP.md', conventions: 'conventions.md', glossary: 'glossary.md' };

export async function main(argv, io = {}) {
  const stdout = io.stdout || ((s) => process.stdout.write(s));
  const stderr = io.stderr || ((s) => process.stderr.write(s));
  const cwd = io.cwd || process.cwd();
  const line = (s = '') => stdout(s + '\n');

  if (argv.length === 0) {
    line(HELP);
    return 0;
  }
  const [command, ...rest] = argv;
  if (command === '--help' || command === '-h' || command === 'help') {
    line(HELP);
    return 0;
  }
  if (command === '--version' || command === '-v' || command === 'version') {
    line(`ctxc ${CTXC_VERSION}`);
    return 0;
  }

  switch (command) {
    case 'build': {
      const flags = getFlags(rest, {
        out: 'string',
        exclude: 'string',
        quiet: 'bool',
        verbose: 'bool',
        format: 'string',
        'no-cache': 'bool',
        help: 'bool',
      });
      if (flags.help) {
        line('usage: ctxc build [path] [--out <dir>] [--exclude <glob>] [--no-cache] [--quiet] [--format human|json]');
        return 0;
      }
      const root = resolve(cwd, flags._[0] || '.');
      const outDir = first(flags.out) || '.ctx';
      const format = first(flags.format) || 'human';
      if (format !== 'human' && format !== 'json') throw new UsageError('--format must be human or json');
      const result = await runBuild({ root, outDir, excludes: flags.exclude || [], cache: !flags['no-cache'] });
      if (!flags.quiet) {
        if (format === 'json') {
          line(
            JSON.stringify(
              {
                files: result.stats.files,
                symbols: result.stats.symbols,
                edges: result.stats.edges,
                skipped: result.stats.skipped,
                languages: result.stats.languages,
                out: outDir,
                code: result.code,
              },
              null,
              2
            )
          );
        } else {
          line(`scan    ${result.stats.files} files (${Object.keys(result.stats.languages).length} languages)`);
          line(
            `index   ${result.stats.symbols} symbols, ${result.stats.edges} edges` +
              (result.stats.skipped ? ` (${result.stats.skipped} skipped)` : '')
          );
          line(`write   ${outDir}/ (MAP.md, symbols.json, conventions.md, glossary.md, manifest.json)`);
        }
      }
      if (result.skipped.length) {
        stderr(`ctxc: warning: ${result.skipped.length} file(s) skipped during build:\n`);
        for (const w of result.warnings) stderr(`  - ${w}\n`);
        return 3;
      }
      return 0;
    }

    case 'check': {
      // --exclude and the positional path must be accepted here: `ctxc build
      // --exclude 'dist/**' && ctxc check` used to fail — check re-discovered
      // WITHOUT the exclude, flagging every excluded file as "new file not in
      // manifest" plus a configHash mismatch. The same path must also be
      // threaded so `ctxc check <path>` mirrors `ctxc build <path>`.
      const flags = getFlags(rest, { out: 'string', exclude: 'string', help: 'bool' });
      if (flags.help) {
        line('usage: ctxc check [path] [--out <dir>] [--exclude <glob>]');
        return 0;
      }
      const root = resolve(cwd, flags._[0] || '.');
      const result = await runCheck({ root, outDir: first(flags.out) || '.ctx', excludes: flags.exclude || [] });
      line(result.message);
      return result.code;
    }

    case 'ask': {
      const flags = getFlags(rest, {
        top: 'string',
        kind: 'string',
        scope: 'string',
        format: 'string',
        out: 'string',
        help: 'bool',
      });
      if (flags.help) {
        line('usage: ctxc ask <query...> [--top N] [--kind <kind>] [--scope <glob>] [--format text|json]');
        return 0;
      }
      const query = flags._.join(' ').trim();
      if (!query) throw new UsageError('ask requires a query, e.g. ctxc ask "where is auth handled"');
      const format = first(flags.format) || 'text';
      if (format !== 'text' && format !== 'json') throw new UsageError('--format must be text or json');
      const index = await loadIndexFrom(cwd, first(flags.out) || '.ctx');
      const results = search(index, query, {
        top: parseTop(first(flags.top), 8),
        kind: first(flags.kind) || null,
        scope: first(flags.scope) || null,
      });
      line(format === 'json' ? formatJson(results) : formatText(results));
      return 0;
    }

    case 'symbols': {
      const flags = getFlags(rest, {
        kind: 'string',
        top: 'string',
        format: 'string',
        out: 'string',
        help: 'bool',
      });
      if (flags.help) {
        line('usage: ctxc symbols [query] [--kind <kind>] [--top N] [--format text|json]');
        return 0;
      }
      const format = first(flags.format) || 'text';
      if (format !== 'text' && format !== 'json') throw new UsageError('--format must be text or json');
      const index = await loadIndexFrom(cwd, first(flags.out) || '.ctx');
      const topRaw = first(flags.top);
      const top = parseTop(topRaw, null);
      const symbols = querySymbols(index, flags._.join(' '), {
        kind: first(flags.kind) || null,
        top: top || null,
      });
      line(format === 'json' ? formatSymbolsJson(symbols) : formatSymbolsText(symbols));
      return 0;
    }

    case 'export': {
      const flags = getFlags(rest, { out: 'string', format: 'string', help: 'bool' });
      if (flags.help) {
        line('usage: ctxc export <MAP|conventions|glossary|graph> [--format json|dot]');
        return 0;
      }
      const name = first(flags._) || '';
      const outDir = first(flags.out) || '.ctx';
      if (name.toLowerCase() === 'graph') {
        const format = first(flags.format) || 'json';
        if (format !== 'json' && format !== 'dot') throw new UsageError('--format must be json or dot');
        let text;
        try {
          text = await readFile(resolve(cwd, outDir, 'symbols.json'), 'utf8');
        } catch {
          stderr(`ctxc: no ${outDir}/ — run ctxc build first\n`);
          return 3;
        }
        const graph = graphFromIndex(loadIndex(text));
        stdout(format === 'dot' ? graphToDot(graph) : graphToJson(graph));
        return 0;
      }
      const file = ARTIFACTS[name.toLowerCase()];
      if (!file) {
        throw new UsageError(
          `export requires an artifact name: ${Object.keys(ARTIFACTS).join(', ')}, graph (got "${name || 'nothing'}")`
        );
      }
      const p = resolve(cwd, outDir, file);
      let text;
      try {
        text = await readFile(p, 'utf8');
      } catch {
        stderr(`ctxc: ${first(flags.out) || '.ctx'}/${file} not found — run \`ctxc build\` first\n`);
        return 3;
      }
      stdout(text);
      return 0;
    }

    case 'stats': {
      const flags = getFlags(rest, { out: 'string', format: 'string', help: 'bool' });
      if (flags.help) {
        line('usage: ctxc stats [path] [--out <dir>] [--format human|json]');
        return 0;
      }
      const format = first(flags.format) || 'human';
      if (format !== 'human' && format !== 'json') throw new UsageError('--format must be human or json');
      const root = resolve(cwd, flags._[0] || '.');
      const outDir = first(flags.out) || '.ctx';
      let manifest;
      try {
        manifest = JSON.parse(await readFile(resolve(root, outDir, 'manifest.json'), 'utf8'));
      } catch {
        stderr(`ctxc: no ${outDir}/manifest.json found under ${root} — run \`ctxc build\` first\n`);
        return 3;
      }
      const stats = manifest.stats || {};
      if (format === 'json') {
        line(
          JSON.stringify(
            {
              out: outDir,
              ctxcVersion: manifest.ctxcVersion ?? null,
              git: manifest.git ?? null,
              stats,
              approximate: Boolean(manifest.approximate),
              contentHash: manifest.contentHash ?? null,
            },
            null,
            2
          )
        );
        return 0;
      }
      const langs = stats.languages || {};
      const langList = Object.entries(langs)
        .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
        .map(([name, count]) => `${name} ${count}`)
        .join(', ');
      const git =
        manifest.git && manifest.git.available
          ? `${manifest.git.sha ?? 'unknown'}${manifest.git.dirty ? ' (dirty)' : ''}`
          : 'not a git repo';
      line(`ctxc stats   ${outDir}/`);
      line(`  build     ctxc ${manifest.ctxcVersion ?? '?'} · ${stats.ms ?? '?'} ms · git ${git}`);
      line(`  files     ${stats.files ?? 0}${langList ? ` (${langList})` : ''}`);
      line(`  symbols   ${stats.symbols ?? 0}`);
      line(`  edges     ${stats.edges ?? 0}`);
      line(`  skipped   ${stats.skipped ?? 0}${manifest.approximate ? ' · approximate index' : ''}`);
      line(`  content   ${manifest.contentHash ? 'hashed' : 'no content hash (older build)'}`);
      return 0;
    }

    case 'clean': {
      const flags = getFlags(rest, { out: 'string', help: 'bool' });
      if (flags.help) {
        line('usage: ctxc clean [path] [--out <dir>]');
        return 0;
      }
      // [path] mirrors every other command: `ctxc clean ../repo` used to
      // silently ignore the positional and clean the cwd instead.
      const root = resolve(cwd, flags._[0] || '.');
      const target = resolve(root, first(flags.out) || '.ctx');
      if (await pathExists(target)) {
        await rm(target, { recursive: true, force: true });
        line(`removed ${target}`);
      } else {
        line(`nothing to remove — ${target} does not exist`);
      }
      return 0;
    }

    case 'mcp': {
      const flags = getFlags(rest, { out: 'string', stdio: 'bool', help: 'bool' });
      if (flags.help) {
        line('usage: ctxc mcp [path] [--out <dir>] [--stdio]  (stdio transport, JSON-RPC on stdin/stdout)');
        return 0;
      }
      const root = resolve(cwd, flags._[0] || '.');
      const server = createMcpServer({ root, outDir: first(flags.out) || '.ctx' });
      // io.stdin / io.stdoutStream let tests drive the transport without
      // touching the process streams; the CLI passes neither.
      await serveMcp({
        server,
        input: io.stdin || process.stdin,
        output: io.stdoutStream || process.stdout,
      });
      return 0;
    }

    case 'watch': {
      const flags = getFlags(rest, {
        out: 'string',
        debounce: 'string',
        help: 'bool',
        quiet: 'bool',
      });
      if (flags.help) {
        line('usage: ctxc watch [path] [--out <dir>] [--debounce <ms>]');
        return 0;
      }
      const root = resolve(cwd, flags._[0] || '.');
      const outDir = first(flags.out) || '.ctx';
      const debounceMs = parseInt(first(flags.debounce) || '250', 10) || 250;
      const build = () => runBuild({ root, outDir });
      const initial = await build();
      if (!flags.quiet) {
        line(
          `initial build: ${initial.stats.files} files, ${initial.stats.symbols} symbols — watching ${root} (ctrl-c to stop)`
        );
      }
      startWatch({
        root,
        outDir,
        build,
        watcherFactory: io.watcherFactory || defaultWatcherFactory,
        setTimeoutFn: io.setTimeoutFn,
        clearTimeoutFn: io.clearTimeoutFn,
        debounceMs,
        log: (msg) => line(msg),
      });
      return 0;
    }

    default:
      stderr(`ctxc: unknown command "${command}"\n`);
      stderr('run `ctxc --help` for usage\n');
      return 2;
  }
}

export async function run(argv = process.argv.slice(2)) {
  try {
    return await main(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`ctxc: ${e.message}\n`);
      process.stderr.write('run `ctxc --help` for usage\n');
      return 2;
    }
    if (e && Number.isInteger(e.exitCode)) {
      process.stderr.write(`ctxc: ${e.message}\n`);
      return e.exitCode;
    }
    process.stderr.write(`ctxc: internal error: ${(e && e.message) || e}\n`);
    if (process.env.CTXC_DEBUG && e && e.stack) process.stderr.write(e.stack + '\n');
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  run().then((code) => {
    process.exitCode = code;
  });
}
