// Python extractor: indentation-shape parsing with decorator + docstring support.
import { scanLines, docBefore } from './scanner.js';
import { truncate } from '../util.js';

const CALL_KEYWORDS = new Set([
  'if', 'elif', 'else', 'for', 'while', 'return', 'raise', 'assert', 'print',
  'with', 'yield', 'await', 'lambda', 'not', 'and', 'or', 'in', 'is', 'del',
  'pass', 'super', 'len', 'range', 'str', 'int', 'float', 'list', 'dict', 'set',
  'tuple', 'type', 'isinstance', 'getattr', 'setattr', 'require',
]);
const CALL_RE = /\b([A-Za-z_][\w.]*)\s*\(/g;
const DEF_RE = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/;
const CLASS_RE = /^(?:async\s+)?class\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?/;
const DECORATOR_RE = /^@\s*([A-Za-z_][\w.]*)/;

function indentWidth(line) {
  const m = line.match(/^[ \t]*/);
  return m[0].replace(/\t/g, '    ').length;
}

/** Docstring for a def/class declared on line i (raw lines needed). */
function docstringAfter(raw, i, codeLine) {
  // same-line docstring: `def f(): "doc"` or triple-quoted start on the header line
  const same = codeLine.match(/:\s*(["'])([\s\S]*)$/);
  if (same) {
    const q = same[1];
    let body = same[2];
    if (body.startsWith(q + q)) {
      // triple-quoted, possibly continuing on later lines
      body = body.slice(2);
      if (body.endsWith(q + q)) return truncate(body.slice(0, -2), 512);
      for (let j = i + 1; j < raw.length; j++) {
        const idx = raw[j].indexOf(q + q);
        if (idx >= 0) {
          body += '\n' + raw[j].slice(0, idx);
          return truncate(body, 512);
        }
        body += '\n' + raw[j];
      }
      return truncate(body, 512);
    }
    return truncate(body, 512) || null;
  }
  // standard: docstring on the following line(s)
  const next = (raw[i + 1] || '').trim();
  const m3 = next.match(/^(["']{3}|["'])([\s\S]*)$/);
  if (!m3) return null;
  const q = m3[1].startsWith(m3[1][0] + m3[1][0]) ? m3[1][0].repeat(3) : m3[1];
  let body = m3[2];
  if (q.length === 3 && body.startsWith(q)) body = body.slice(3);
  if (body.endsWith(q)) return truncate(body.slice(0, -q.length), 512);
  for (let j = i + 2; j < raw.length; j++) {
    const idx = raw[j].indexOf(q);
    if (idx >= 0) {
      body += '\n' + raw[j].slice(0, idx);
      return truncate(body, 512);
    }
    body += '\n' + raw[j];
  }
  return truncate(body, 512);
}

export function extractPython({ content }) {
  const { raw, code, bare } = scanLines(content, 'python');
  const symbols = [];
  const imports = [];
  const callNames = [];
  const classStack = []; // {name, indent}
  let pendingDecorators = [];

  for (let i = 0; i < bare.length; i++) {
    const line = bare[i];
    const trimmed = line.trim();
    if (!trimmed) continue;
    const indent = indentWidth(line);

    while (classStack.length && classStack[classStack.length - 1].indent >= indent) {
      classStack.pop();
    }

    const codeTrimmed = code[i].trim();

    const dec = trimmed.match(DECORATOR_RE);
    if (dec) {
      pendingDecorators.push(truncate(codeTrimmed.replace(/^@\s*/, ''), 160));
      continue;
    }

    const dm = trimmed.match(DEF_RE);
    const cm = trimmed.match(CLASS_RE);
    if (dm || cm) {
      const isClass = Boolean(cm) && !dm;
      const name = isClass ? cm[1] : dm[1];
      const parentEntry = classStack[classStack.length - 1];
      const parent = parentEntry ? parentEntry.name : undefined;
      let kind;
      if (isClass) kind = 'class';
      else if (parent) kind = 'method';
      else if (/^(test_[a-z0-9_]+|[a-z0-9_]+_test)$/.test(name)) kind = 'test';
      else kind = 'function';
      symbols.push({
        name,
        kind,
        parent,
        line: i + 1,
        signature: truncate(codeTrimmed, 240),
        doc: docstringAfter(raw, i, code[i]),
        decorators: pendingDecorators.length ? pendingDecorators : undefined,
      });
      pendingDecorators = [];
      if (isClass) classStack.push({ name, indent });
      continue;
    }

    pendingDecorators = [];

    const im = trimmed.match(/^from\s+([.\w]+)\s+import\s+/);
    if (im) {
      imports.push(im[1]);
      continue;
    }
    const im2 = trimmed.match(/^import\s+(.+)/);
    if (im2) {
      const first = im2[1].split(',')[0].trim().split(/\s+as\s+/)[0].trim();
      if (first) imports.push(first);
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
