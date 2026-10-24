// Line scanner that blanks comments and (optionally) strings while preserving
// line structure, so downstream regex extractors never see commented code.
//
// Returns three parallel arrays of lines (1-based indexing by consumers):
//   raw  — original lines (docs, docstrings live here)
//   code — comments blanked, string contents kept (signatures, imports)
//   bare — comments AND string contents blanked (structure, declarations)
//
// Template literals (`...`) may span lines and nest `${ ... }` expressions;
// their text and interpolation braces are blanked so they can never corrupt
// brace depth or keyword detection.

const JS_LIKE = { line: '//', block: true, strings: ['"', "'", '`'] };
const HASH = { line: '#', block: false, strings: ['"', "'", '`'] };

function configFor(lang) {
  if (lang === 'python') return { ...HASH, triple: true, strings: ['"', "'"] };
  if (lang === 'rust') return { ...JS_LIKE, charLiterals: true };
  return JS_LIKE;
}

export function scanLines(content, lang) {
  const cfg = configFor(lang);
  const raw = [];
  const code = [];
  const bare = [];

  let rawLine = '';
  let codeLine = '';
  let bareLine = '';

  let state = 'code'; // code | linecomment | blockcomment | str | tpl
  let quote = '';
  let triple = false;
  // Brace depth of each active `${ ... }` template interpolation. While this
  // stack is non-empty we are inside interpolation code: braces are tracked
  // (and blanked) instead of contributing to the file's structural depth.
  const exprStack = [];

  const flush = () => {
    raw.push(rawLine);
    code.push(codeLine);
    bare.push(bareLine);
    rawLine = '';
    codeLine = '';
    bareLine = '';
  };

  const src = String(content);
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (state === 'code') {
      if (ch === '\n') {
        flush();
        continue;
      }
      rawLine += ch;
      if (ch === cfg.line[0] && (cfg.line.length === 1 || next === cfg.line[1])) {
        if (cfg.line.length === 2) {
          codeLine += '  ';
          bareLine += '  ';
          rawLine += next;
          i++;
        } else {
          codeLine += ' ';
          bareLine += ' ';
        }
        state = 'linecomment';
        continue;
      }
      if (cfg.block && ch === '/' && next === '*') {
        rawLine += next;
        i++;
        codeLine += '  ';
        bareLine += '  ';
        state = 'blockcomment';
        continue;
      }
      if (cfg.charLiterals && ch === "'") {
        if (src[i + 1] === '\\' && src[i + 3] === "'") {
          rawLine += src[i + 1] + src[i + 2] + src[i + 3];
          codeLine += '   ';
          bareLine += '   ';
          i += 3;
          continue;
        }
        if (src[i + 2] === "'") {
          rawLine += src[i + 1] + src[i + 2];
          codeLine += ' ';
          bareLine += ' ';
          i += 2;
          continue;
        }
        // lifetime like 'a — not a string; keep as plain code
        codeLine += ch;
        bareLine += ch;
        continue;
      }
      // `${` opens a template interpolation.
      if (ch === '$' && next === '{') {
        rawLine += next;
        i++;
        codeLine += '  ';
        bareLine += '  ';
        exprStack.push(0);
        continue;
      }
      if (exprStack.length) {
        if (ch === '{') {
          exprStack[exprStack.length - 1]++;
          codeLine += ' ';
          bareLine += ' ';
          continue;
        }
        if (ch === '}') {
          codeLine += ' ';
          bareLine += ' ';
          if (exprStack[exprStack.length - 1] === 0) {
            exprStack.pop();
            state = 'tpl';
          } else {
            exprStack[exprStack.length - 1]--;
          }
          continue;
        }
      }
      if (cfg.strings.includes(ch)) {
        if (cfg.triple && next === ch && src[i + 2] === ch) {
          quote = ch;
          triple = true;
          state = 'str';
          rawLine += ch + ch;
          codeLine += '   ';
          bareLine += '   ';
          i += 2;
          continue;
        }
        quote = ch;
        triple = false;
        state = ch === '`' ? 'tpl' : 'str';
        codeLine += ch;
        bareLine += ' ';
        continue;
      }
      codeLine += ch;
      bareLine += ch;
      continue;
    }

    if (state === 'linecomment') {
      if (ch === '\n') {
        state = 'code';
        flush();
        continue;
      }
      rawLine += ch;
      codeLine += ' ';
      bareLine += ' ';
      continue;
    }

    if (state === 'blockcomment') {
      if (ch === '\n') {
        flush();
        continue;
      }
      rawLine += ch;
      codeLine += ' ';
      bareLine += ' ';
      if (ch === '*' && next === '/') {
        rawLine += next;
        i++;
        codeLine += '  ';
        bareLine += '  ';
        state = 'code';
      }
      continue;
    }

    if (state === 'str') {
      if (ch === '\n') {
        if (triple) {
          codeLine += ' ';
          bareLine += ' ';
          flush();
          continue;
        }
        // Unterminated single-line string: degrade gracefully, resume as code.
        state = 'code';
        flush();
        continue;
      }
      rawLine += ch;
      if (ch === '\\' && i + 1 < src.length) {
        const n = src[i + 1];
        rawLine += n;
        i++;
        codeLine += n;
        bareLine += ' ';
        continue;
      }
      if (ch === quote && (!cfg.triple || !triple || src[i + 1] === quote)) {
        if (triple) {
          if (src[i + 1] === quote && src[i + 2] === quote) {
            rawLine += quote + quote;
            i += 2;
            codeLine += '   ';
            bareLine += '   ';
            state = 'code';
            triple = false;
            continue;
          }
        } else {
          codeLine += ch;
          bareLine += ' ';
          state = 'code';
          continue;
        }
      }
      codeLine += ch;
      bareLine += ' ';
      continue;
    }

    // state === 'tpl' — template literals may span lines and nest `${ ... }`.
    if (ch === '\n') {
      flush();
      continue;
    }
    rawLine += ch;
    if (ch === '\\' && i + 1 < src.length) {
      const n = src[i + 1];
      rawLine += n;
      i++;
      codeLine += ' ';
      bareLine += ' ';
      continue;
    }
    if (ch === '$' && next === '{') {
      rawLine += next;
      i++;
      codeLine += '  ';
      bareLine += '  ';
      exprStack.push(0);
      state = 'code';
      continue;
    }
    if (ch === '`') {
      codeLine += ch;
      bareLine += ' ';
      state = 'code';
      continue;
    }
    codeLine += ' ';
    bareLine += ' ';
  }
  // flush() on '\n' already pushed the last line — flush unconditionally here
  // only when chars are pending, or every file ending in a newline would gain
  // a phantom empty line (LOC counts and last line numbers off by one).
  if (rawLine !== '' || codeLine !== '' || bareLine !== '') flush();
  return { raw, code, bare };
}

/** Count net brace depth change of a line (bare content only). */
export function braceDelta(line) {
  let d = 0;
  for (const ch of line) {
    if (ch === '{') d++;
    else if (ch === '}') d--;
  }
  return d;
}

/**
 * Walk backwards from line `i` collecting the comment block directly above it.
 * `markers` are line prefixes that count as doc lines (e.g. ['//', '///', '*']).
 */
export function docBefore(raw, i, markers) {
  const parts = [];
  let j = i - 1;
  while (j >= 0) {
    const t = raw[j].trim();
    if (!t) break;
    if (t.endsWith('*/')) {
      // block comment tail: take lines up to and including the opener
      let k = j;
      while (k >= 0) {
        parts.unshift(raw[k].trim());
        if (raw[k].includes('/*')) break;
        k--;
      }
      j = k - 1;
      break;
    }
    if (!markers.some((m) => t.startsWith(m))) break;
    parts.unshift(t);
    j--;
  }
  let text = parts.join('\n');
  text = text
    .replace(/^\s*\/\*+\s?/, '')
    .replace(/^\s*\/\/+\/?\s?/gm, '')
    .replace(/^\s*\*+\s?/gm, '')
    .replace(/\s*\*+\/\s*$/, '')
    .trim();
  return text || null;
}
