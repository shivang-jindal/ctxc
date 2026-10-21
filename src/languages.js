// Language detection (by extension) + extractor registry.
import { extractJavaScript } from './extract/javascript.js';
import { extractPython } from './extract/python.js';
import { extractGo } from './extract/go.js';
import { extractRust } from './extract/rust.js';

const EXT_LANGUAGES = {
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.py': 'python',
  '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
};

const EXTRACTORS = {
  javascript: extractJavaScript,
  typescript: extractJavaScript,
  python: extractPython,
  go: extractGo,
  rust: extractRust,
};

/** Resolve the dot-extension of a posix path, lowercased ('' when none). */
export function extOf(rel) {
  const base = rel.slice(rel.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

export function detectLanguage(rel) {
  return EXT_LANGUAGES[extOf(rel)] || null;
}

export function getExtractor(language) {
  return EXTRACTORS[language] || null;
}

/** File variants an import specifier may resolve to, given a base path. */
export const ALL_SOURCE_EXTS = Object.keys(EXT_LANGUAGES);

export function resolutionVariants(base) {
  const out = [base];
  for (const ext of ALL_SOURCE_EXTS) out.push(base + ext);
  for (const ext of ALL_SOURCE_EXTS) out.push(base + '/index' + ext);
  const leaf = base.slice(base.lastIndexOf('/') + 1);
  if (leaf && leaf !== base) {
    for (const ext of ALL_SOURCE_EXTS) out.push(base + '/' + leaf + ext);
  }
  out.push(base + '/__init__.py');
  out.push(base + '/mod.rs');
  out.push(base + '/main.rs');
  return out;
}
