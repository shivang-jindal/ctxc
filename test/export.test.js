// ctxc export graph — JSON/DOT rendering, escaping, and exit codes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { main } from '../src/cli.js';
import { runBuild } from '../src/build.js';
import { tempRepo, tempDir, cleanup, writeText } from './helpers.js';

// Fake git runner: never spawns a process from tests.
const fakeExec = async () => ({ code: 1, stdout: '', stderr: 'git unavailable in tests' });

function io(cwd) {
  const out = { text: '', err: '' };
  return {
    cwd,
    out,
    stdout: (s) => {
      out.text += s;
    },
    stderr: (s) => {
      out.err += s;
    },
  };
}

async function buildFixture(t, fixture = 'mini-repo') {
  const repo = await tempRepo(fixture);
  t.after(() => cleanup(repo));
  const result = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(
    result.code,
    0,
    `fixture build should be clean: ${result.warnings.join('; ')}`
  );
  return repo;
}

test('export graph (default json) lists nodes and known import edges', async (t) => {
  const repo = await buildFixture(t);
  const env = io(repo);
  const code = await main(['export', 'graph'], env);
  assert.equal(code, 0);
  assert.equal(env.out.err, '');

  const graph = JSON.parse(env.out.text);
  assert.ok(graph.nodes.length > 0, 'graph has nodes');
  for (const n of graph.nodes) {
    assert.deepEqual(Object.keys(n), ['id', 'path', 'loc']);
    assert.equal(n.id, n.path);
    assert.equal(typeof n.loc, 'number');
  }
  assert.ok(
    graph.nodes.some((n) => n.id === 'src/index.js'),
    'indexed files become nodes'
  );

  const seen = new Set(graph.edges.map((e) => `${e.from}\u0000${e.to}`));
  for (const [from, to] of [
    ['src/index.js', 'src/util.js'],
    ['src/index.js', 'src/auth/refresh.js'],
    ['src/auth/refresh.js', 'src/util.js'],
    ['tests/refresh.test.js', 'src/auth/refresh.js'],
    ['src/cli-entry.js', 'src/index.js'],
  ]) {
    assert.ok(seen.has(`${from}\u0000${to}`), `expected edge ${from} -> ${to}`);
  }

  // Only resolved import edges: endpoints must be indexed files (no `re`/`fmt`).
  const ids = new Set(graph.nodes.map((n) => n.id));
  for (const e of graph.edges) {
    assert.deepEqual(Object.keys(e), ['from', 'to']);
    assert.ok(ids.has(e.from), `edge from unknown node: ${e.from}`);
    assert.ok(ids.has(e.to), `edge to unknown node: ${e.to}`);
  }
});

test('export graph --format dot emits digraph with expected edge lines', async (t) => {
  const repo = await buildFixture(t);
  const env = io(repo);
  const code = await main(['export', 'graph', '--format', 'dot'], env);
  assert.equal(code, 0);
  assert.equal(env.out.err, '');
  assert.ok(env.out.text.startsWith('digraph ctx {\n'), 'opens digraph ctx');
  assert.ok(env.out.text.endsWith('}\n'), 'closes digraph');
  assert.ok(env.out.text.includes('  "src/index.js" -> "src/util.js";\n'));
  assert.ok(
    env.out.text.includes('  "tests/refresh.test.js" -> "src/auth/refresh.js";\n')
  );
});

test('export graph --format dot escapes quotes and backslashes in ids', async (t) => {
  const dir = await tempDir('ctxc-graph-');
  t.after(() => cleanup(dir));
  await writeText(
    join(dir, '.ctx', 'symbols.json'),
    JSON.stringify({
      specVersion: 1,
      ctxcVersion: '0.0.0',
      files: [
        { path: 'src/quote"name.js', language: 'javascript', loc: 1 },
        { path: 'src/back\\slash.js', language: 'javascript', loc: 2 },
      ],
      symbols: [],
      edges: [
        { from: 'src/quote"name.js', to: 'src/back\\slash.js', kind: 'imports', resolved: true },
      ],
    })
  );
  const env = io(dir);
  const code = await main(['export', 'graph', '--format', 'dot'], env);
  assert.equal(code, 0);
  assert.ok(
    env.out.text.includes('  "src/quote\\"name.js" -> "src/back\\\\slash.js";\n'),
    `escaped edge line missing in:\n${env.out.text}`
  );
});

test('export graph without .ctx/ exits 3 with honest message', async (t) => {
  const dir = await tempDir('ctxc-noctx-');
  t.after(() => cleanup(dir));
  const env = io(dir);
  const code = await main(['export', 'graph'], env);
  assert.equal(code, 3);
  assert.equal(env.out.text, '');
  assert.equal(env.out.err, 'ctxc: no .ctx/ — run ctxc build first\n');
});

test('empty graph exports valid empty json and bare digraph, exit 0', async (t) => {
  const dir = await tempDir('ctxc-emptygraph-');
  t.after(() => cleanup(dir));
  await writeText(
    join(dir, '.ctx', 'symbols.json'),
    JSON.stringify({
      specVersion: 1,
      ctxcVersion: '0.0.0',
      files: [{ path: 'a.js', language: 'javascript', loc: 3 }],
      symbols: [],
      edges: [],
    })
  );

  const jsonEnv = io(dir);
  const jsonCode = await main(['export', 'graph'], jsonEnv);
  assert.equal(jsonCode, 0);
  assert.deepEqual(JSON.parse(jsonEnv.out.text), {
    nodes: [{ id: 'a.js', path: 'a.js', loc: 3 }],
    edges: [],
  });

  const dotEnv = io(dir);
  const dotCode = await main(['export', 'graph', '--format', 'dot'], dotEnv);
  assert.equal(dotCode, 0);
  assert.equal(dotEnv.out.text, 'digraph ctx {\n}\n');
});
