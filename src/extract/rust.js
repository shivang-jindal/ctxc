// Rust extractor: fn/struct/enum/trait/type, impl & mod bodies, `use` imports.
import { scanLines, braceDelta, docBefore } from './scanner.js';
import { truncate } from '../util.js';

const CALL_KEYWORDS = new Set([
  'if', 'for', 'while', 'match', 'return', 'let', 'fn', 'macro_rules', 'println',
  'format', 'vec', 'String', 'Vec', 'Some', 'None', 'Ok', 'Err', 'Box', 'Option',
  'Result', 'default', 'into', 'unwrap', 'expect', 'collect', 'iter', 'push',
  'new', 'assert', 'assert_eq', 'panic', 'mod', 'use', 'impl', 'struct', 'enum',
  'trait', 'type', 'as', 'in', 'move', 'await', 'unsafe', 'loop', 'break',
  'continue', 'where', 'dyn', 'crate', 'super', 'self',
]);
const CALL_RE = /\b([A-Za-z_][\w]*)\s*\(/g;
const MODIFIERS = '(?:(?:pub(?:\\([^)]*\\))?|async|unsafe|const|extern\\s+"[^"]*")\\s+)*';
const FN_RE = new RegExp('^' + MODIFIERS + 'fn\\s+([A-Za-z_][\\w]*)');
const STRUCT_RE = /^(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/;
const ENUM_RE = /^(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/;
const TRAIT_RE = /^(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/;
const TYPE_RE = /^(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)/;
const IMPL_RE = /^impl(?:<[^>]*>)?\s+(?:([A-Za-z_]\w*)\s+for\s+)?([A-Za-z_][\w:]*)/;
const MOD_DECL_RE = /^(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*(\{)?\s*;?\s*$/;
const MOD_IMPORT_RE = /^(?:pub\s+)?mod\s+([A-Za-z_]\w*)\s*;\s*$/;
const USE_SINGLE_RE = /^(?:pub\s+)?use\s+(.+?);/;
const USE_OPEN_RE = /^(?:pub\s+)?use\s+([A-Za-z_][\w:]*(?:::\{)?.*)$/;
const DOC_MARKERS = ['///'];

export function extractRust({ content }) {
  const { raw, code, bare } = scanLines(content, 'rust');
  const symbols = [];
  const imports = [];
  const callNames = [];
  const contexts = []; // {type: 'impl'|'mod', name, bodyDepth}
  let pendingUse = null; // accumulating `use x::{ ... };`

  for (let i = 0; i < bare.length; i++) {
    const line = bare[i];
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Pop contexts whose bodies have closed. Without this the array only
    // grows: a stale `impl` keeps matching same-depth fns later in the file
    // (a fn inside a following `mod` at the same depth gets labeled a method
    // of the old impl).
    const depth = currentDepth(bare, i);
    while (contexts.length && contexts[contexts.length - 1].bodyDepth > depth) contexts.pop();

    // ---- imports ----
    if (pendingUse !== null) {
      pendingUse += ' ' + trimmed;
      if (trimmed.includes(';')) {
        imports.push(normalizeUse(pendingUse));
        pendingUse = null;
      }
      continue;
    }
    const single = trimmed.match(USE_SINGLE_RE);
    if (single) {
      imports.push(single[1].trim());
      continue;
    }
    const open = trimmed.match(USE_OPEN_RE);
    if (open && !trimmed.includes(';')) {
      pendingUse = open[1];
      continue;
    }
    const modImport = trimmed.match(MOD_IMPORT_RE);
    if (modImport) {
      imports.push(modImport[1]);
      continue;
    }
    // `pub mod x { ... }` — track as a context below, not an import

    // ---- declarations ----
    let m = trimmed.match(FN_RE);
    if (m) {
      // innermost matching context (scan from the top of the stack), so a fn
      // in a nested impl/mod attaches to the nearest enclosing body
      let ctx = null;
      for (let ci = contexts.length - 1; ci >= 0; ci--) {
        if (contexts[ci].bodyDepth === depth) { ctx = contexts[ci]; break; }
      }
      symbols.push({
        name: m[1],
        kind: ctx && ctx.type === 'impl' ? 'method' : 'function',
        parent: ctx && ctx.type === 'impl' ? ctx.name : undefined,
        line: i + 1,
        signature: truncate(code[i].trim(), 240),
        doc: docBefore(raw, i, DOC_MARKERS),
      });
      continue;
    }
    m = trimmed.match(IMPL_RE);
    if (m) {
      contexts.push({
        type: 'impl',
        name: m[2],
        bodyDepth: currentDepth(bare, i) + 1,
      });
      continue;
    }
    m = trimmed.match(MOD_DECL_RE);
    if (m) {
      if (m[2]) {
        symbols.push({
          name: m[1],
          kind: 'module',
          line: i + 1,
          signature: truncate(code[i].trim(), 240),
          doc: docBefore(raw, i, DOC_MARKERS),
        });
        contexts.push({ type: 'mod', name: m[1], bodyDepth: currentDepth(bare, i) + 1 });
      }
      continue;
    }
    m =
      trimmed.match(STRUCT_RE) ||
      trimmed.match(ENUM_RE) ||
      trimmed.match(TRAIT_RE) ||
      trimmed.match(TYPE_RE);
    if (m) {
      let kind = 'type';
      if (STRUCT_RE.test(trimmed)) kind = 'struct';
      else if (ENUM_RE.test(trimmed)) kind = 'enum';
      else if (TRAIT_RE.test(trimmed)) kind = 'trait';
      symbols.push({
        name: m[1],
        kind,
        line: i + 1,
        signature: truncate(code[i].trim(), 240),
        doc: docBefore(raw, i, DOC_MARKERS),
      });
      continue;
    }

    CALL_RE.lastIndex = 0;
    let call;
    while ((call = CALL_RE.exec(code[i])) !== null) {
      const last = call[1];
      if (last && !CALL_KEYWORDS.has(last)) callNames.push(last);
    }
  }

  return { symbols, imports, callNames, lines: bare.length };
}

function normalizeUse(text) {
  let s = text.replace(/;.*$/, '').trim();
  s = s.replace(/\{[^}]*\}/g, (grp) => {
    const inner = grp.slice(1, -1);
    const parts = inner.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length <= 1) return ':' + (parts[0] || '');
    return '';
  });
  return s.trim().replace(/::+$/, '');
}

// Brace depth before line i, computed once per file.
const depthCache = new WeakMap();
function currentDepth(bare, i) {
  let cache = depthCache.get(bare);
  if (!cache) {
    cache = [];
    let d = 0;
    for (let k = 0; k < bare.length; k++) {
      cache.push(d);
      d += braceDelta(bare[k]);
    }
    depthCache.set(bare, cache);
  }
  return cache[i];
}
