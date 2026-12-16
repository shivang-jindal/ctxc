// ctxc check — CI staleness check against the committed .ctx/manifest.json.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { discover } from './walk.js';
import { sha256 } from './util.js';
import { configHashOf, contentHashOf } from './manifest.js';

// Artifacts covered by manifest.contentHash. manifest.json is excluded by
// design: it carries the hash, so it cannot verify itself.
const HASHED_ARTIFACTS = ['MAP.md', 'symbols.json', 'conventions.md', 'glossary.md'];

export async function runCheck({ root = process.cwd(), outDir = '.ctx', excludes = [] } = {}) {
  const absRoot = resolve(root);
  const manifestPath = resolve(absRoot, outDir, 'manifest.json');
  let text;
  try {
    text = await readFile(manifestPath, 'utf8');
  } catch {
    return {
      code: 3, // missing/partial build, not "stale" — nothing to compare against
      message: `no ${outDir}/manifest.json found — run \`ctxc build\` first`,
    };
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    return { code: 3, message: `${outDir}/manifest.json is corrupt — run \`ctxc build\`` };
  }

  const { files: discovered, ignorePatterns } = await discover(absRoot, { excludes, outDir });
  const current = {};
  for (const { rel } of discovered) {
    try {
      const buf = await readFile(join(absRoot, ...rel.split('/')));
      current[rel] = sha256(buf);
    } catch {
      // unreadable file: not part of the verifiable set
    }
  }

  const problems = [];
  const previous = manifest.files || {};
  const prevKeys = Object.keys(previous).sort();
  const curKeys = Object.keys(current).sort();

  for (const key of curKeys) {
    if (!(key in previous)) {
      problems.push(`new file not in manifest: ${key}`);
    } else if (previous[key] !== current[key]) {
      problems.push(`content changed: ${key}`);
    }
  }
  for (const key of prevKeys) {
    if (!(key in current)) problems.push(`file removed: ${key}`);
  }

  const configHash = configHashOf({ ignorePatterns, excludes, outDir });
  if (manifest.configHash && manifest.configHash !== configHash) {
    problems.push('configuration changed (ignore files or excludes)');
  }

  // Artifact integrity: manifest.contentHash is the hash over the generated
  // artifacts. Source hashes can match while .ctx/ itself was edited by hand,
  // corrupted, or half-committed (e.g. conflict markers in MAP.md) — a CI gate
  // for a committed .ctx/ must catch that. Older manifests without a content
  // hash are still checked for source-tree staleness only.
  if (typeof manifest.contentHash === 'string') {
    const artifacts = {};
    for (const name of HASHED_ARTIFACTS) {
      try {
        artifacts[name] = await readFile(resolve(absRoot, outDir, name), 'utf8');
      } catch {
        problems.push(`artifact missing: ${outDir}/${name} (run \`ctxc build\`)`);
      }
    }
    if (Object.keys(artifacts).length === HASHED_ARTIFACTS.length) {
      if (contentHashOf(artifacts) !== manifest.contentHash) {
        problems.push('generated artifacts changed since the last build (content hash mismatch)');
      }
    }
  }

  if (problems.length) {
    return {
      code: 1,
      message: `${outDir}/ is stale — ${problems.length} difference${problems.length === 1 ? '' : 's'}:\n` +
        problems.slice(0, 20).map((p) => `  - ${p}`).join('\n') +
        (problems.length > 20 ? `\n  … and ${problems.length - 20} more` : '') +
        `\nrun \`ctxc build\` to refresh`,
      problems,
    };
  }
  return { code: 0, message: `${outDir}/ is up to date (${curKeys.length} files verified)`, problems: [] };
}
