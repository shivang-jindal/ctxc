// Gitignore-syntax matcher (globs, `**`, `!` negation, anchoring, dir-only rules).
import { toPosix } from './util.js';

function escapeRe(ch) {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? '\\' + ch : ch;
}

/** Translate one gitignore glob body into a regex source (no anchors). */
export function globToRegexSource(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:[^/]+/)*';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else if (c === '[') {
      let j = i + 1;
      if (pattern[j] === '!' || pattern[j] === '^') j++;
      if (pattern[j] === ']') j++;
      while (j < pattern.length && pattern[j] !== ']') j++;
      if (j >= pattern.length) {
        out += '\\[';
      } else {
        let cls = pattern.slice(i + 1, j);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        out += '[' + cls.replace(/\\/g, '\\\\') + ']';
        i = j;
      }
    } else if (c === '\\' && i + 1 < pattern.length) {
      out += escapeRe(pattern[++i]);
    } else {
      out += escapeRe(c);
    }
  }
  return out;
}

export function compileRule(rawLine) {
  let pattern = rawLine;
  // trailing whitespace is trimmed unless escaped
  pattern = pattern.replace(/(?<!\\)\s+$/, '');
  if (!pattern || pattern.startsWith('#')) return null;
  let negate = false;
  if (pattern.startsWith('!')) {
    negate = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith('\\#') || pattern.startsWith('\\!')) {
    pattern = pattern.slice(1);
  }
  const dirOnly = pattern.endsWith('/');
  if (dirOnly) pattern = pattern.slice(0, -1);
  let anchored = false;
  if (pattern.startsWith('/')) {
    anchored = true;
    pattern = pattern.slice(1);
  }
  if (pattern.includes('/')) anchored = true;
  if (!pattern) return null;
  const body = globToRegexSource(pattern);
  const source = anchored ? '^' + body + '$' : '^(?:.*/)?' + body + '$';
  return { negate, dirOnly, pattern: rawLine, regex: new RegExp(source) };
}

export function parseIgnore(text) {
  const rules = [];
  for (const line of String(text).split(/\r?\n/)) {
    const rule = compileRule(line);
    if (rule) rules.push(rule);
  }
  return rules;
}

/**
 * A set of rules relative to one base directory.
 * match(relPath, isDir) -> true (ignored) | false (explicitly re-included)
 *                          | null (no opinion).
 * Semantics: last matching rule wins; once a parent directory is ignored,
 * nothing beneath it can be re-included (git behaviour).
 */
export class IgnoreSet {
  constructor(rules = []) {
    this.rules = rules;
  }

  match(relPath, isDir) {
    const rel = toPosix(relPath);
    if (!rel) return null;
    const parts = rel.split('/');
    let sawReincludedAncestor = false;
    for (let i = 0; i < parts.length; i++) {
      const prefix = parts.slice(0, i + 1).join('/');
      const isLast = i === parts.length - 1;
      const dir = isLast ? isDir : true;
      let decision = null;
      for (const rule of this.rules) {
        if (rule.dirOnly && !dir) continue;
        if (rule.regex.test(prefix)) decision = rule.negate ? false : true;
      }
      if (decision === true) return true;
      if (decision === false) {
        if (isLast) return false;
        sawReincludedAncestor = true;
      }
    }
    return sawReincludedAncestor ? false : null;
  }
}

/** Combine several rule lists (later lists win on ties). */
export function combineSets(...ruleLists) {
  const rules = [];
  for (const list of ruleLists) rules.push(...list);
  return new IgnoreSet(rules);
}

/** Convenience: build an IgnoreSet from ignore-file text. */
export function ignoreSetFromText(text) {
  return new IgnoreSet(parseIgnore(text));
}
