// Deterministic file discovery honoring .gitignore / .ctxignore / excludes.
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { parseIgnore, IgnoreSet } from './ignore.js';
import { toPosix, byString } from './util.js';

const IGNORE_FILES = ['.gitignore', '.ctxignore'];
const VCS_DIRS = new Set(['.git', '.hg', '.svn']);

async function loadIgnoreSet(dirAbs) {
  const rules = [];
  for (const name of IGNORE_FILES) {
    try {
      const text = await readFile(join(dirAbs, name), 'utf8');
      rules.push(...parseIgnore(text));
    } catch {
      // no ignore file in this directory — fine
    }
  }
  return rules.length ? new IgnoreSet(rules) : null;
}

function ignoredBy(sets, rel, isDir) {
  let decision = null;
  for (const { base, set } of sets) {
    if (base && !(rel === base || rel.startsWith(base + '/'))) continue;
    const sub = base ? rel.slice(base.length + 1) : rel;
    if (!sub) continue;
    const d = set.match(sub, isDir);
    if (d !== null) decision = d;
  }
  return decision === true;
}

/**
 * Discover files under root.
 * Returns { files: [{ rel }] sorted by rel, ignorePatterns: string[] }.
 * `rel` paths always use posix separators.
 */
export async function discover(root, { excludes = [], outDir = '.ctx' } = {}) {
  // --out may be absolute (--out C:/x/.ctx) or escape the root (--out ../.ctx);
  // walked rel paths can never equal those, so the out dir was never excluded
  // and the build hashed its own outputs — making `ctxc check` stale forever.
  // Translate to the true root-relative form (sentinel when outside root).
  const rootAbs = join(root);
  const absOut = resolve(rootAbs, outDir);
  const relOut = relative(rootAbs, absOut);
  const outside = relOut === '..' || relOut.startsWith(`..${sep}`) || isAbsolute(relOut);
  const outRel = !outside && relOut ? toPosix(relOut) : ' ctxc-out-outside-root';
  const rootSetRules = [];
  for (const name of IGNORE_FILES) {
    try {
      const text = await readFile(join(rootAbs, name), 'utf8');
      rootSetRules.push(...parseIgnore(text));
    } catch {
      // absent
    }
  }
  rootSetRules.push(...excludes.flatMap((glob) => parseIgnore(glob)));
  const sets = [];
  if (rootSetRules.length) sets.push({ base: '', set: new IgnoreSet(rootSetRules) });

  const files = [];
  const ignorePatterns = [...rootSetRules.map((r) => r.pattern)];

  async function walk(dirRel) {
    const dirAbs = dirRel ? join(rootAbs, ...dirRel.split('/')) : rootAbs;
    let entries;
    try {
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => byString(a.name, b.name));

    let childSets = sets;
    if (dirRel) {
      const nested = await loadIgnoreSet(dirAbs);
      if (nested) {
        childSets = [...sets, { base: dirRel, set: nested }];
        ignorePatterns.push(...nested.rules.map((r) => r.pattern));
      }
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue; // avoid loops; deterministic
      const rel = dirRel ? dirRel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (VCS_DIRS.has(entry.name)) continue;
        if (rel === outRel) continue;
        if (ignoredBy(childSets, rel, true)) continue;
        await walk(rel);
      } else if (entry.isFile()) {
        if (ignoredBy(childSets, rel, false)) continue;
        files.push({ rel });
      }
    }
  }

  await walk('');
  files.sort((a, b) => byString(a.rel, b.rel));
  return { files, ignorePatterns };
}
