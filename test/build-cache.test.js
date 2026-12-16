// Incremental parse cache: a warm build must reuse unchanged files and stay
// byte-identical to a cold build (the cache may never change the output).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, rm } from 'node:fs/promises';
import { runBuild } from '../src/build.js';
import { tempRepo, cleanup, writeText } from './helpers.js';

const fakeExec = async () => ({ code: 1, stdout: '', stderr: 'git unavailable in tests' });
const ARTIFACTS = ['MAP.md', 'symbols.json', 'conventions.md', 'glossary.md'];

async function snapshot(repo) {
  const out = {};
  for (const name of ARTIFACTS) out[name] = await readFile(join(repo, '.ctx', name), 'utf8');
  return out;
}

test('warm build reuses unchanged files and produces identical artifacts', async (t) => {
  const repo = await tempRepo();
  t.after(() => cleanup(repo));

  const cold = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(cold.reused, 0);
  const coldArtifacts = await snapshot(repo);

  const warm = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(warm.reused, cold.stats.files, 'every unchanged file is reused');
  assert.deepEqual(await snapshot(repo), coldArtifacts, 'cache must not change the output');
});

test('one changed file is re-parsed, the rest reused, output matches a cold build', async (t) => {
  const repo = await tempRepo();
  t.after(() => cleanup(repo));
  const first = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });

  const target = join(repo, 'src', 'index.js');
  const content = await readFile(target, 'utf8');
  await writeText(target, content + '\nexport const cacheProbe = 1;\n');

  const warm = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(warm.reused, first.stats.files - 1, 'only the changed file is re-parsed');
  const warmArtifacts = await snapshot(repo);

  // Cold rebuild of the same tree: the cached output must match it exactly.
  await rm(join(repo, '.ctx'), { recursive: true, force: true });
  const cold = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(cold.reused, 0);
  assert.deepEqual(warmArtifacts, await snapshot(repo));
});

test('cache:false never reuses, corrupt cache falls back to a cold build', async (t) => {
  const repo = await tempRepo();
  t.after(() => cleanup(repo));
  const cold = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  const noCache = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec, cache: false });
  assert.equal(noCache.reused, 0);

  await writeText(join(repo, '.ctx', 'parse-cache.json'), '{not json');
  const recovered = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(recovered.reused, 0, 'corrupt cache is discarded, not fatal');
  assert.equal(recovered.stats.files, cold.stats.files);

  // A version bump invalidates the cache.
  const cache = JSON.parse(await readFile(join(repo, '.ctx', 'parse-cache.json'), 'utf8'));
  cache.ctxcVersion = '0.0.0-other';
  await writeText(join(repo, '.ctx', 'parse-cache.json'), JSON.stringify(cache));
  const bumped = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(bumped.reused, 0);
});

test('malformed or foreign cache entries are ignored, not trusted', async (t) => {
  const repo = await tempRepo();
  t.after(() => cleanup(repo));
  await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  const cachePath = join(repo, '.ctx', 'parse-cache.json');
  const cache = JSON.parse(await readFile(cachePath, 'utf8'));
  const [a, b] = Object.keys(cache.entries);
  assert.ok(a && b, 'fixture needs at least two files');
  const origA = cache.entries[a];
  const origB = cache.entries[b];

  // Malformed: valid JSON, extraction missing the arrays (used to crash).
  cache.entries[a] = { hash: origA.hash, extracted: { rel: a, language: origA.extracted.language, loc: 1 } };
  // Malformed deeper: right shape, wrong element types (crashed on 'name').
  cache.entries[b] = {
    hash: origB.hash,
    extracted: { ...origB.extracted, symbols: [null], imports: [42], callNames: 'nope', loc: -5 },
  };
  await writeText(cachePath, JSON.stringify(cache));

  const warm = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.equal(warm.reused, Object.keys(cache.entries).length - 2, 'both bad entries re-parsed');
  const warmArtifacts = await snapshot(repo);

  await rm(join(repo, '.ctx'), { recursive: true, force: true });
  await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.deepEqual(warmArtifacts, await snapshot(repo), 'bad entries must not change the output');
});

test('a poisoned entry (another file extraction) is rejected', async (t) => {
  const repo = await tempRepo();
  t.after(() => cleanup(repo));
  await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  const cachePath = join(repo, '.ctx', 'parse-cache.json');
  const cache = JSON.parse(await readFile(cachePath, 'utf8'));
  const [a, b] = Object.keys(cache.entries);
  assert.ok(a && b, 'fixture needs at least two files');
  cache.entries[b] = { hash: cache.entries[b].hash, extracted: cache.entries[a].extracted };
  await writeText(cachePath, JSON.stringify(cache));
  await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  const warmArtifacts = await snapshot(repo);

  await rm(join(repo, '.ctx'), { recursive: true, force: true });
  await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.deepEqual(warmArtifacts, await snapshot(repo), 'a foreign extraction must not leak into the output');
});

test('any malformed cache entry is treated as a miss, never a crash', async (t) => {
  const repo = await tempRepo();
  t.after(() => cleanup(repo));
  await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  const cachePath = join(repo, '.ctx', 'parse-cache.json');
  const valid = JSON.parse(await readFile(cachePath, 'utf8'));
  const [key] = Object.keys(valid.entries);
  assert.ok(key, 'fixture needs at least one file');
  const good = valid.entries[key];

  // Every variant is valid JSON with the right hash/rel where it matters,
  // so only shape validation can reject it.
  const variants = {
    'entry is a number': 42,
    'entry is null': null,
    'entry is an array': [],
    'hash is not a string': { ...good, hash: 7 },
    'extracted is missing': { hash: good.hash },
    'extracted is a string': { hash: good.hash, extracted: 'nope' },
    'extracted.rel points elsewhere': { ...good, extracted: { ...good.extracted, rel: 'elsewhere.js' } },
    'symbols is not an array': { ...good, extracted: { ...good.extracted, symbols: {} } },
    'a symbol is null': { ...good, extracted: { ...good.extracted, symbols: [null] } },
    'a symbol is empty': { ...good, extracted: { ...good.extracted, symbols: [{}] } },
    'a symbol name is not a string': {
      ...good,
      extracted: { ...good.extracted, symbols: [{ name: 1, kind: 'function', line: 1 }] },
    },
    'a symbol line is not a number': {
      ...good,
      extracted: { ...good.extracted, symbols: [{ name: 'x', kind: 'function', line: '1' }] },
    },
    'a symbol parent is not a string': {
      ...good,
      extracted: { ...good.extracted, symbols: [{ name: 'x', kind: 'function', line: 1, parent: 42 }] },
    },
    'decorators contain non-strings': {
      ...good,
      extracted: { ...good.extracted, symbols: [{ name: 'x', kind: 'function', line: 1, decorators: [42] }] },
    },
    'imports contain non-strings': { ...good, extracted: { ...good.extracted, imports: [42] } },
    'callNames is not an array': { ...good, extracted: { ...good.extracted, callNames: 'nope' } },
    'loc is negative': { ...good, extracted: { ...good.extracted, loc: -5 } },
    'loc is a string': { ...good, extracted: { ...good.extracted, loc: '1' } },
    'approximate is not a boolean': { ...good, approximate: 'yes' },
  };

  for (const [label, bad] of Object.entries(variants)) {
    const entries = {};
    for (const rel of Object.keys(valid.entries)) entries[rel] = bad;
    await writeText(cachePath, JSON.stringify({ ...valid, entries }));
    const warm = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec }); // must not throw
    assert.equal(warm.reused, 0, `${label}: no entry may be reused`);
  }

  // The entries container itself must be a plain object map.
  for (const [label, entries] of Object.entries({
    'entries is an array': [],
    'entries is a string': 'nope',
    'entries is null': null,
  })) {
    await writeText(cachePath, JSON.stringify({ ...valid, entries }));
    const warm = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
    assert.equal(warm.reused, 0, `${label}: cache must be discarded`);
  }

  // After all that abuse the output still equals a cold build.
  const warmArtifacts = await snapshot(repo);
  await rm(join(repo, '.ctx'), { recursive: true, force: true });
  await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  assert.deepEqual(warmArtifacts, await snapshot(repo));
});

test('entries for deleted files are pruned from the cache', async (t) => {
  const repo = await tempRepo();
  t.after(() => cleanup(repo));
  await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  const cache = JSON.parse(await readFile(join(repo, '.ctx', 'parse-cache.json'), 'utf8'));
  const rel = Object.keys(cache.entries)[0];
  assert.ok(rel);
  await rm(join(repo, rel));
  const rebuilt = await runBuild({ root: repo, outDir: '.ctx', exec: fakeExec });
  const after = JSON.parse(await readFile(join(repo, '.ctx', 'parse-cache.json'), 'utf8'));
  assert.equal(after.entries[rel], undefined, 'deleted file must not linger in the cache');
  assert.equal(rebuilt.stats.files, Object.keys(after.entries).length);
});
