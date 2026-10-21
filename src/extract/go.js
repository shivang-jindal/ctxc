// Go extractor: func/type declarations, import blocks, `//` docs.
import { scanLines, docBefore } from './scanner.js';
import { truncate } from '../util.js';

const CALL_KEYWORDS = new Set([
  'if', 'for', 'switch', 'return', 'go', 'defer', 'range', 'make', 'new', 'len',
  'cap', 'append', 'copy', 'delete', 'panic', 'recover', 'print', 'println',
  'close', 'complex', 'real', 'imag', 'string', 'int', 'byte', 'bool', 'error',
  'select', 'case', 'func', 'chan',
]);
const CALL_RE = /\b([A-Za-z_][\w.]*)\s*\(/g;
const METHOD_RE = /^func\s+\(([^)]*)\)\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/;
const FUNC_RE = /^func\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/;
const TYPE_STRUCT_RE = /^type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s+struct\b/;
const TYPE_INTERFACE_RE = /^type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s+interface\b/;
const TYPE_ALIAS_RE = /^type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s+([A-Za-z_][\w.\[\]*]*)/;
const SINGLE_IMPORT_RE = /^import\s+(?:[\w.]+\s+)?"([^"]+)"/;
const BLOCK_IMPORT_RE = /^\s*(?:[\w.]+\s+)?"([^"]+)"/;

function receiverType(receiver) {
  const m = receiver.trim().match(/\*?\s*([A-Za-z_]\w*)\s*$/);
  return m ? m[1] : null;
}

export function extractGo({ content }) {
  const { raw, code, bare } = scanLines(content, 'go');
  const symbols = [];
  const imports = [];
  const callNames = [];
  let inImportBlock = false;

  for (let i = 0; i < bare.length; i++) {
    const line = bare[i].trim();
    // Imports live in `code` (strings kept); declarations use `bare` (strings
    // blanked) so quoted paths are never mistaken for structure.
    const importLine = code[i].trim();
    if (!line && !importLine) continue;

    if (inImportBlock) {
      if (importLine === ')') {
        inImportBlock = false;
        continue;
      }
      const im = importLine.match(BLOCK_IMPORT_RE);
      if (im) imports.push(im[1]);
      continue;
    }

    if (/^import\s*\($/.test(importLine)) {
      inImportBlock = true;
      continue;
    }
    const si = importLine.match(SINGLE_IMPORT_RE);
    if (si) {
      imports.push(si[1]);
      continue;
    }

    let m = line.match(METHOD_RE);
    if (m) {
      symbols.push({
        name: m[2],
        kind: 'method',
        parent: receiverType(m[1]) || undefined,
        line: i + 1,
        signature: truncate(code[i].trim(), 240),
        doc: docBefore(raw, i, ['//']),
      });
      continue;
    }
    m = line.match(FUNC_RE);
    if (m) {
      symbols.push({
        name: m[1],
        kind: 'function',
        line: i + 1,
        signature: truncate(code[i].trim(), 240),
        doc: docBefore(raw, i, ['//']),
      });
      continue;
    }
    m = line.match(TYPE_INTERFACE_RE);
    if (m) {
      symbols.push({
        name: m[1],
        kind: 'interface',
        line: i + 1,
        signature: truncate(code[i].trim(), 240),
        doc: docBefore(raw, i, ['//']),
      });
      continue;
    }
    m = line.match(TYPE_STRUCT_RE);
    if (m) {
      symbols.push({
        name: m[1],
        kind: 'struct',
        line: i + 1,
        signature: truncate(code[i].trim(), 240),
        doc: docBefore(raw, i, ['//']),
      });
      continue;
    }
    m = line.match(TYPE_ALIAS_RE);
    if (m) {
      symbols.push({
        name: m[1],
        kind: 'type',
        line: i + 1,
        signature: truncate(code[i].trim(), 240),
        doc: docBefore(raw, i, ['//']),
      });
      continue;
    }

    CALL_RE.lastIndex = 0;
    let call;
    while ((call = CALL_RE.exec(code[i])) !== null) {
      const full = call[1];
      const last = full.includes('.') ? full.slice(full.lastIndexOf('.') + 1) : full;
      if (!CALL_KEYWORDS.has(last)) callNames.push(last);
    }
  }

  return { symbols, imports, callNames, lines: bare.length };
}
