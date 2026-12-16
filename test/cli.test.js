// ctxc clean — removes the out dir under the requested root, not the cwd.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { access, mkdir } from 'node:fs/promises';
import { runBuild } from '../src/build.js';
import { main } from '../src/cli.js';
import { tempRepo, tempDir, cleanup, makeIO } from './helpers.js';

const fakeExec = async () => ({ code: 1, stdout: '', stderr: 'git unavailable in tests' });

async function builtRepo(t, outDir = '.ctx') {
  const repo = await tempRepo('mini-repo');
  t.after(() => cleanup(repo));
  const result = await runBuild({ root: repo, outDir, exec: fakeExec });
  assert.equal(result.code, 0, `fixture build should be clean: ${result.warnings.join('; ')}`);
  return repo;
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

test('clean removes <path>/.ctx without touching the cwd', async (t) => {
  const repo = await builtRepo(t);
  const elsewhere = await tempDir('ctxc-clean-cwd-');
  t.after(() => cleanup(elsewhere));
  await mkdir(join(elsewhere, '.ctx'), { recursive: true });

  const env = makeIO(elsewhere);
  assert.equal(await main(['clean', repo], env), 0);
  assert.equal(await exists(join(repo, '.ctx')), false);
  assert.equal(await exists(join(elsewhere, '.ctx')), true, 'cwd .ctx must be untouched');
  assert.match(env.out.text, /^removed .*\.ctx/);
});

test('clean honors --out for a custom output dir', async (t) => {
  const repo = await builtRepo(t, 'build-ctx');
  const env = makeIO(repo);
  assert.equal(await main(['clean', '--out', 'build-ctx'], env), 0);
  assert.equal(await exists(join(repo, 'build-ctx')), false);
});

test('clean is a no-op with an honest message when the dir is absent', async (t) => {
  const dir = await tempDir('ctxc-clean-empty-');
  t.after(() => cleanup(dir));
  const env = makeIO(dir);
  assert.equal(await main(['clean'], env), 0);
  assert.match(env.out.text, /nothing to remove/);
  assert.match(env.out.text, /does not exist/);
});
