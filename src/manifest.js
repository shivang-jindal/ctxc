// manifest.json construction. Determinism: everything except `stats.ms` and
// live git state is a pure function of the input tree + config.
import { sha256, stableJson } from './util.js';

export const SPEC_VERSION = 1;

export function configHashOf({ ignorePatterns, excludes, outDir }) {
  const payload = JSON.stringify({
    specVersion: SPEC_VERSION,
    outDir,
    excludes: [...excludes].sort(),
    ignorePatterns: [...ignorePatterns].sort(),
  });
  return sha256(payload);
}

/** Content hash over the generated artifacts (excluding the manifest itself). */
export function contentHashOf(artifacts) {
  const keys = Object.keys(artifacts).sort();
  const payload = keys.map((k) => `${k}\n${sha256(artifacts[k])}`).join('\n');
  return sha256(payload);
}

export function buildManifest({
  ctxcVersion,
  git,
  configHash,
  files, // {rel: hash} (sorted insertion)
  skipped,
  approximateFiles,
  contentHash,
  stats,
}) {
  return {
    specVersion: SPEC_VERSION,
    ctxcVersion,
    git: { available: Boolean(git.available), sha: git.sha ?? null, dirty: Boolean(git.dirty) },
    configHash,
    files,
    skipped: skipped.map((s) => ({ path: s.path, reason: s.reason, detail: s.detail ?? null })),
    approximate: approximateFiles.length > 0,
    approximateFiles,
    contentHash,
    stats,
  };
}

export function serializeManifest(manifest) {
  return stableJson(manifest);
}
