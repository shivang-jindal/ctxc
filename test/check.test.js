// ctxc check — staleness detection: source hashes, config hash, artifact
// integrity (manifest.contentHash), and CLI exit codes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { runBuild } from '../src/build.js';
import { runCheck } from '../src/check.js';
import { main } from '../src/cli.js';
import { tempRepo, tempDir, cleanup, writeText, readJson, makeIO } from './helpers.js';

// Fake git runner: never spawns a process from tests.
const fakeExec = async () => ({ code: 1, stdout: '', stderr: 'git unavailable in tests' });

async function builtRepo(t) {
  const repo = await tempRepo('mini-repo');
  t.after(() => cleanup(repo));
  const result = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(result.code, 0, `fixture build should be clean: ${result.warnings.join('; ')}`);
  return repo;
}

test('check passes right after a build', async (t) => {
  const repo = await builtRepo(t);
  const result = await runCheck({ root: repo });
  assert.equal(result.code, 0);
  assert.match(result.message, /up to date/);
  assert.deepEqual(result.problems, []);
});

test('check fails when a source file changes', async (t) => {
  const repo = await builtRepo(t);
  const p = join(repo, 'src', 'index.js');
  await writeText(p, (await readFile(p, 'utf8')) + '\n// changed\n');
  const result = await runCheck({ root: repo });
  assert.equal(result.code, 1);
  assert.ok(result.problems.includes('content changed: src/index.js'), result.message);
  assert.match(result.message, /run `ctxc build` to refresh/);
});

test('check fails when a generated artifact is edited by hand', async (t) => {
  const repo = await builtRepo(t);
  const p = join(repo, '.ctx', 'MAP.md');
  await writeText(p, (await readFile(p, 'utf8')) + '\n<<<<<<< conflict marker\n');
  const result = await runCheck({ root: repo });
  assert.equal(result.code, 1);
  assert.ok(
    result.problems.includes('generated artifacts changed since the last build (content hash mismatch)'),
    result.message
  );
  // Source files are untouched: this is purely an artifact-integrity failure.
  assert.ok(!result.problems.some((p) => p.startsWith('content changed:')), result.message);
});

test('check reports missing generated artifacts', async (t) => {
  const repo = await builtRepo(t);
  await rm(join(repo, '.ctx', 'glossary.md'));
  const result = await runCheck({ root: repo });
  assert.equal(result.code, 1);
  assert.ok(result.problems.includes('artifact missing: .ctx/glossary.md (run `ctxc build`)'), result.message);
});

test('check is green again after a rebuild', async (t) => {
  const repo = await builtRepo(t);
  await writeText(join(repo, '.ctx', 'symbols.json'), '{"broken":true}\n');
  assert.equal((await runCheck({ root: repo })).code, 1);
  const rebuilt = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(rebuilt.code, 0);
  const result = await runCheck({ root: repo });
  assert.equal(result.code, 0, result.message);
});

test('check skips artifact integrity for older manifests without contentHash', async (t) => {
  const repo = await builtRepo(t);
  const manifestPath = join(repo, '.ctx', 'manifest.json');
  const manifest = await readJson(manifestPath);
  delete manifest.contentHash;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  // Artifacts may even be edited: an old manifest has nothing to compare against.
  await writeText(join(repo, '.ctx', 'MAP.md'), '# hand-edited\n');
  const result = await runCheck({ root: repo });
  assert.equal(result.code, 0, result.message);
});

test('check exits 3 when .ctx/ was never built', async (t) => {
  const dir = await tempDir('ctxc-check-empty-');
  t.after(() => cleanup(dir));
  const result = await runCheck({ root: dir });
  assert.equal(result.code, 3);
  assert.match(result.message, /no \.ctx\/manifest\.json found/);
});

test('cli: check returns the staleness exit code and prints the message', async (t) => {
  const repo = await builtRepo(t);
  const fresh = makeIO(repo);
  assert.equal(await main(['check'], fresh), 0);
  assert.match(fresh.out.text, /up to date/);

  await writeText(join(repo, '.ctx', 'conventions.md'), '# edited\n');
  const stale = makeIO(repo);
  assert.equal(await main(['check'], stale), 1);
  assert.match(stale.out.text, /is stale/);
  assert.match(stale.out.text, /content hash mismatch/);
});
