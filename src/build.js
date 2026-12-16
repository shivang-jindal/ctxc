// Build pipeline: discover → parse → enrich → render → write .ctx/.
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { discover } from './walk.js';
import { detectLanguage, getExtractor } from './languages.js';
import { resolveImportEdges, resolveCallEdges, communities, hotspots } from './graph.js';
import { gitInfo, gitSubjects, gitBranches, gitChurn } from './git.js';
import { defaultExec } from './exec.js';
import { loadProjectMeta, detectEntryPoints, analyzeTests } from './detect.js';
import { renderMap } from './map.js';
import { renderConventions } from './conventions.js';
import { renderGlossary } from './glossary.js';
import { configHashOf, contentHashOf, buildManifest, serializeManifest, SPEC_VERSION } from './manifest.js';
import { sha256, stableJson, pathStem, toPosix, byString, truncate } from './util.js';

export const CTXC_VERSION = (() => {
  try {
    const text = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    return JSON.parse(text).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

export const ARTIFACT_NAMES = ['MAP.md', 'symbols.json', 'conventions.md', 'glossary.md', 'manifest.json'];

// Incremental parse cache: per-file extraction results keyed by content hash.
// It only skips work that is a pure function of the file content, so a cached
// build is byte-identical to a fresh one. Invalidated on ctxc version bumps.
const PARSE_CACHE = 'parse-cache.json';
const PARSE_CACHE_VERSION = 1;

function emptyCache() {
  return { version: PARSE_CACHE_VERSION, ctxcVersion: CTXC_VERSION, entries: {} };
}

/**
 * An entry is reusable only if it is well-formed AND belongs to this file:
 * the stored extraction carries its own `rel`, so a poisoned entry (file A's
 * hash paired with file B's extraction) is rejected instead of silently
 * changing the output.
 */
function isUsableCacheEntry(entry, rel, hash) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) || entry.hash !== hash) return false;
  if (entry.approximate !== undefined && typeof entry.approximate !== 'boolean') return false;
  const ext = entry.extracted;
  if (!ext || typeof ext !== 'object' || Array.isArray(ext) || ext.rel !== rel) return false;
  if (typeof ext.loc !== 'number' || !Number.isFinite(ext.loc) || ext.loc < 0) return false;
  if (
    !Array.isArray(ext.symbols) ||
    !ext.symbols.every(
      (s) =>
        s &&
        typeof s === 'object' &&
        typeof s.name === 'string' &&
        typeof s.kind === 'string' &&
        Number.isFinite(s.line) &&
        (s.parent === undefined || s.parent === null || typeof s.parent === 'string') &&
        (s.signature === undefined || s.signature === null || typeof s.signature === 'string') &&
        (s.doc === undefined || s.doc === null || typeof s.doc === 'string') &&
        (s.decorators === undefined || (Array.isArray(s.decorators) && s.decorators.every((d) => typeof d === 'string'))) &&
        (s.approximate === undefined || typeof s.approximate === 'boolean')
    )
  ) {
    return false;
  }
  if (!Array.isArray(ext.imports) || !ext.imports.every((i) => typeof i === 'string')) return false;
  if (!Array.isArray(ext.callNames) || !ext.callNames.every((c) => typeof c === 'string')) return false;
  return true;
}

async function readParseCache(outAbs) {
  try {
    const data = JSON.parse(await readFile(join(outAbs, PARSE_CACHE), 'utf8'));
    if (
      data &&
      data.version === PARSE_CACHE_VERSION &&
      data.ctxcVersion === CTXC_VERSION &&
      data.entries &&
      typeof data.entries === 'object' &&
      !Array.isArray(data.entries)
    ) {
      return data;
    }
  } catch {
    // missing/corrupt cache is a cold build, never an error
  }
  return emptyCache();
}

function countLoc(content) {
  const lines = String(content).split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

function moduleSymbol(rel) {
  const base = rel.slice(rel.lastIndexOf('/') + 1);
  return {
    name: base,
    kind: 'module',
    line: 1,
    signature: null,
    doc: null,
    approximate: true,
  };
}

function qualify(rel, sym) {
  const parts = [pathStem(rel)];
  if (sym.parent) parts.push(sym.parent);
  parts.push(sym.name);
  return parts.join('.');
}

export async function runBuild(options = {}) {
  const {
    root = process.cwd(),
    outDir = '.ctx',
    excludes = [],
    clock = () => Date.now(),
    exec = defaultExec,
    maxHotspots = 12,
    cache = true,
  } = options;
  const startedAt = clock();
  const absRoot = resolve(root);

  // 1. discover
  const { files: discovered, ignorePatterns } = await discover(absRoot, { excludes, outDir });

  // 2. read + hash
  const records = [];
  const skipped = [];
  const fileHashes = {};
  const contents = new Map();
  for (const { rel } of discovered) {
    const abs = join(absRoot, ...rel.split('/'));
    let buf;
    try {
      buf = await readFile(abs);
    } catch (e) {
      skipped.push({ path: rel, reason: 'unreadable', detail: truncate(String(e && e.message), 200) });
      continue;
    }
    fileHashes[rel] = sha256(buf);
    const content = buf.toString('utf8');
    contents.set(rel, content);
    records.push({ rel, content });
  }
  const filesMeta = records.map((r) => ({ path: r.rel, loc: countLoc(r.content) }));

  // 3. parse (unchanged files are reused from .ctx/parse-cache.json)
  const outAbs = resolve(absRoot, outDir);
  const previousCache = cache ? await readParseCache(outAbs) : emptyCache();
  const nextEntries = {};
  let reused = 0;
  const languageByPath = new Map();
  const approximateFiles = [];
  const extracted = [];
  for (const rec of records) {
    const language = detectLanguage(rec.rel);
    languageByPath.set(rec.rel, language || 'other');
    const cached = previousCache.entries[rec.rel];
    if (
      cached &&
      cached.extracted &&
      cached.extracted.language === language &&
      isUsableCacheEntry(cached, rec.rel, fileHashes[rec.rel])
    ) {
      extracted.push(cached.extracted);
      if (cached.approximate) approximateFiles.push(rec.rel);
      nextEntries[rec.rel] = cached;
      reused += 1;
      continue;
    }
    const extractor = getExtractor(language);
    if (!extractor) {
      approximateFiles.push(rec.rel);
      const record = {
        rel: rec.rel,
        language,
        symbols: [moduleSymbol(rec.rel)],
        imports: [],
        callNames: [],
        loc: countLoc(rec.content),
      };
      extracted.push(record);
      nextEntries[rec.rel] = { hash: fileHashes[rec.rel], approximate: true, extracted: record };
      continue;
    }
    if (rec.content.includes('\u0000')) {
      skipped.push({ path: rec.rel, reason: 'parser-error', detail: 'contains NUL bytes (binary file?)' });
      continue;
    }
    try {
      const res = extractor({ path: rec.rel, content: rec.content.replace(/\r\n/g, '\n') });
      const record = {
        rel: rec.rel,
        language,
        symbols: res.symbols || [],
        imports: res.imports || [],
        callNames: res.callNames || [],
        loc: res.lines ?? countLoc(rec.content),
      };
      extracted.push(record);
      nextEntries[rec.rel] = { hash: fileHashes[rec.rel], extracted: record };
    } catch (e) {
      skipped.push({ path: rec.rel, reason: 'parser-error', detail: truncate(String(e && e.message), 200) });
    }
  }

  // 4. qualify + sort symbols
  const symbols = [];
  for (const ext of extracted) {
    for (const s of ext.symbols) {
      symbols.push({
        name: s.name,
        qualified: qualify(ext.rel, s),
        kind: s.kind,
        path: ext.rel,
        line: s.line,
        signature: s.signature || null,
        doc: s.doc || null,
        ...(s.parent ? { parent: s.parent } : {}),
        ...(s.decorators && s.decorators.length ? { decorators: s.decorators } : {}),
        ...(s.approximate ? { approximate: true } : {}),
      });
    }
  }
  symbols.sort(
    (a, b) =>
      byString(a.path, b.path) || a.line - b.line || byString(a.name, b.name) || byString(a.kind, b.kind)
  );

  // 5. edges
  const importEdges = resolveImportEdges(extracted, languageByPath);
  const resolvedTargets = new Map();
  for (const e of importEdges) {
    if (e.kind === 'imports' && e.resolved) {
      if (!resolvedTargets.has(e.from)) resolvedTargets.set(e.from, []);
      resolvedTargets.get(e.from).push(e.to);
    }
  }
  for (const ext of extracted) ext.resolvedImports = resolvedTargets.get(ext.rel) || [];
  const callEdges = resolveCallEdges(extracted, symbols);
  const edges = [...importEdges, ...callEdges].sort(
    (a, b) => byString(a.from, b.from) || byString(a.to, b.to) || byString(a.kind, b.kind)
  );

  // 6. git enrichment (degrades to null)
  const git = await gitInfo(exec, absRoot);
  const [subjects, branches, churnRaw] = await Promise.all([
    gitSubjects(exec, absRoot, 200),
    gitBranches(exec, absRoot, 100),
    gitChurn(exec, absRoot, 200),
  ]);
  const churn = git.available ? churnRaw : null;

  // 7. repo shape
  const meta = await loadProjectMeta(absRoot);
  const entryPoints = detectEntryPoints({ meta, contents, symbols });
  const tests = analyzeTests(filesMeta.map((f) => ({ path: f.path })));
  const hotRows = hotspots({ files: filesMeta, importEdges, churn });
  const { components: compPaths, isolated } = communities(
    importEdges,
    filesMeta.map((f) => f.path)
  );
  const comps = compPaths.map((members) => {
    const set = new Set(members);
    const topFiles = hotRows
      .filter((h) => set.has(h.path))
      .slice(0, 3)
      .map((h) => ({ path: h.path, score: h.score }));
    const first = members[0];
    const name = first.includes('/') ? first.slice(0, first.indexOf('/')) : first;
    return { name, members, topFiles };
  });
  const langCounts = new Map();
  for (const lang of languageByPath.values()) langCounts.set(lang, (langCounts.get(lang) || 0) + 1);
  const languages = [...langCounts.entries()]
    .map(([language, files]) => ({ language, files }))
    .sort((a, b) => b.files - a.files || byString(a.language, b.language));
  const dirCounts = new Map();
  for (const f of filesMeta) {
    const top = f.path.includes('/') ? f.path.slice(0, f.path.indexOf('/')) : '(root)';
    dirCounts.set(top, (dirCounts.get(top) || 0) + 1);
  }
  const topDirs = [...dirCounts.entries()]
    .map(([dir, files]) => ({ dir, files }))
    .sort((a, b) => byString(a.dir, b.dir));

  // 8. render artifacts
  const mapMd = renderMap({
    ctxcVersion: CTXC_VERSION,
    meta,
    languages,
    topDirs,
    entryPoints,
    communities: comps,
    isolatedCount: isolated,
    hotspots: hotRows,
    maxHotspots,
    tests,
    churnAvailable: Boolean(churn),
    gitAvailable: Boolean(git.available),
  });

  const approximateSet = new Set(approximateFiles);
  const symbolsJson = stableJson({
    specVersion: SPEC_VERSION,
    ctxcVersion: CTXC_VERSION,
    files: filesMeta.map((f) => ({
      path: f.path,
      language: languageByPath.get(f.path) || 'other',
      loc: f.loc,
      ...(approximateSet.has(f.path) ? { approximate: true } : {}),
    })),
    symbols,
    edges,
  });

  const conventionsMd = renderConventions({
    files: filesMeta,
    contents,
    symbols,
    importEdges,
    languageByPath,
    subjects: git.available ? subjects : null,
    branches: git.available ? branches : null,
    meta,
  });

  const glossaryMd = renderGlossary(symbols);

  // 9. manifest
  const artifacts = {
    'MAP.md': mapMd,
    'symbols.json': symbolsJson,
    'conventions.md': conventionsMd,
    'glossary.md': glossaryMd,
  };
  const contentHash = contentHashOf(artifacts);
  const configHash = configHashOf({ ignorePatterns, excludes, outDir });
  const manifest = buildManifest({
    ctxcVersion: CTXC_VERSION,
    git,
    configHash,
    files: fileHashes,
    skipped,
    approximateFiles,
    contentHash,
    stats: {
      files: Object.keys(fileHashes).length,
      symbols: symbols.length,
      edges: edges.length,
      skipped: skipped.length,
      languages: Object.fromEntries(languages.map((l) => [l.language, l.files])),
      ms: clock() - startedAt,
    },
  });
  artifacts['manifest.json'] = serializeManifest(manifest);

  // 10. write
  await mkdir(outAbs, { recursive: true });
  for (const name of Object.keys(artifacts).sort()) {
    await writeFile(join(outAbs, name), artifacts[name], 'utf8');
  }
  if (cache) {
    await writeFile(
      join(outAbs, PARSE_CACHE),
      JSON.stringify({ version: PARSE_CACHE_VERSION, ctxcVersion: CTXC_VERSION, entries: nextEntries }),
      'utf8'
    );
  }

  return {
    code: skipped.length ? 3 : 0,
    root: absRoot,
    outDir,
    stats: manifest.stats,
    reused,
    skipped,
    warnings: skipped.map((s) => `${s.path}: ${s.reason}${s.detail ? ` (${s.detail})` : ''}`),
  };
}
