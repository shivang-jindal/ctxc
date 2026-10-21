// Shared utilities: hashing, deterministic JSON, tokenizing, path helpers.
import { createHash } from 'node:crypto';

export function sha256(data) {
  return 'sha256:' + createHash('sha256').update(data).digest('hex');
}

export function truncate(text, max = 512) {
  if (typeof text !== 'string') return null;
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

/** JSON with stable formatting (2-space indent + trailing newline). */
export function stableJson(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

/** Convert any path to posix separators. */
export function toPosix(p) {
  return String(p).replace(/\\/g, '/');
}

/** Posix-normalize a relative path ("a/../b" -> "b"). Keeps leading "..". */
export function normalizeRel(p) {
  const parts = toPosix(p).split('/');
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop();
      else out.push('..');
    } else out.push(part);
  }
  return out.join('/');
}

/** Posix join of a relative base and a relative spec. */
export function posixJoin(base, spec) {
  const b = toPosix(base);
  const dir = b.includes('/') ? b.slice(0, b.lastIndexOf('/')) : '';
  return normalizeRel((dir ? dir + '/' : '') + toPosix(spec));
}

/** Path stem used for qualified names: "src/auth/refresh.ts" -> "src.auth.refresh". */
export function pathStem(rel) {
  const p = toPosix(rel);
  const noExt = p.replace(/\.[^./]+$/, '');
  return noExt.split('/').filter(Boolean).join('.');
}

const WORD_RE = /[A-Z]+(?![a-z])|[A-Z][a-z0-9]*|[a-z0-9]+/g;

/** Split an identifier into lowercase tokens (camelCase / snake_case / kebab-case). */
export function splitIdentifier(name) {
  const tokens = [];
  for (const piece of String(name).split(/[_\-\s]+/)) {
    if (!piece) continue;
    const matches = piece.match(WORD_RE);
    if (matches) for (const m of matches) tokens.push(m.toLowerCase());
    else tokens.push(piece.toLowerCase());
  }
  return tokens;
}

export function caseStyle(name) {
  const s = String(name);
  if (/^[A-Z0-9]+(_[A-Z0-9]+)+$/.test(s)) return 'UPPER_SNAKE';
  if (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(s)) return 'snake_case';
  if (/^[a-z0-9]+(-[a-z0-9]+)+$/.test(s)) return 'kebab-case';
  if (/^[A-Z][a-zA-Z0-9]*$/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s.slice(1))) return 'PascalCase';
  if (/^[a-z][a-zA-Z0-9]*$/.test(s) && /[A-Z]/.test(s)) return 'camelCase';
  if (/^[a-z][a-z0-9]*$/.test(s)) return 'lowercase';
  if (/^[A-Z][A-Z0-9]*$/.test(s)) return 'UPPER';
  return 'other';
}

export function tokenize(text) {
  if (!text) return [];
  return String(text).toLowerCase().match(/[a-z0-9_]+/g) || [];
}

/** First sentence of a doc string, escaped for markdown tables. */
export function firstSentence(doc, max = 140) {
  if (!doc) return '';
  const m = String(doc).split(/(?<=[.!?])\s/)[0] || doc;
  return truncate(m, max) || '';
}

export function escapeCell(text) {
  return String(text || '').replace(/\|/g, '\\|');
}

/** Compare function for arrays of strings (default sort). */
export function byString(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function countBy(items, keyFn) {
  const out = new Map();
  for (const item of items) {
    const k = keyFn(item);
    out.set(k, (out.get(k) || 0) + 1);
  }
  return out;
}

/** Sorted [key, count] pairs: count desc, then key asc. */
export function sortedCounts(map) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || byString(a[0], b[0]));
}
