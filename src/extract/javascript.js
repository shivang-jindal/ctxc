// JS/TS extractor: regex + brace-shape parsing (no dependencies).
import { scanLines, braceDelta, docBefore } from './scanner.js';
import { truncate } from '../util.js';

const MODIFIERS =
  '(?:(?:public|private|protected|static|async|readonly|abstract|override|declare|accessor|get|set)\\s+)*';
const METHOD_RE = new RegExp(
  '^\\s*' + MODIFIERS + '(?:\\*\\s*)?([A-Za-z_$][\\w$]*)\\s*\\([^)]*\\)\\s*(?::[^={;]*)?(?:\\{|=>|;|$)'
);
const CONTROL = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'try', 'with',
  'typeof', 'new', 'delete', 'await', 'yield', 'super', 'void', 'throw', 'case',
  'function', 'in', 'of', 'instanceof',
]);
const CALL_KEYWORDS = new Set([
  ...CONTROL, 'require', 'console', 'Math', 'Object', 'Array', 'String', 'Number',
  'Boolean', 'JSON', 'Promise', 'Symbol', 'Map', 'Set', 'window', 'document',
  'parseInt', 'parseFloat', 'isNaN', 'undefined', 'not', 'and', 'or',
]);

const DECLS = [
  { kind: 'function', re: /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/ },
  { kind: 'class', re: /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'interface', re: /^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'type', re: /^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/ },
  { kind: 'enum', re: /^(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/ },
  {
    kind: 'function',
    re: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/,
  },
  { kind: 'function', re: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?function\b/ },
  { kind: 'const', re: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/ },
];

const IMPORT_PATTERNS = [
  /import\s+(?:type\s+)?(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/g,
  /export\s+[^;'"]*?\sfrom\s*['"]([^'"]+)['"]/g,
  /require\s*\(\s*['"]([^'"]+)['"]/g,
  /import\s*\(\s*['"]([^'"]+)['"]/g,
];
const CALL_RE = /\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/g;
const DOC_MARKERS = ['//', '///', '/*', '*', '/**'];

export function extractJavaScript({ content }) {
  const { raw, code, bare } = scanLines(content, 'javascript');
  const symbols = [];
  const imports = [];
  const callNames = [];

  // --- imports (comments stripped, strings kept) ---
  const codeText = code.join('\n');
  for (const re of IMPORT_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(codeText)) !== null) imports.push(m[1]);
  }

  // --- declarations ---
  let depth = 0;
  const contexts = []; // {name, kind: 'class'|'interface', bodyDepth}

  for (let i = 0; i < bare.length; i++) {
    const line = bare[i];
    const startDepth = depth;
    const trimmed = line.trim();

    if (trimmed) {
      // members of the innermost class/interface body
      const ctx = contexts.find((c) => c.bodyDepth === startDepth);
      if (ctx) {
        const mm = line.match(METHOD_RE);
        if (mm && !CONTROL.has(mm[1])) {
          symbols.push({
            name: mm[1],
            kind: 'method',
            parent: ctx.name,
            line: i + 1,
            signature: truncate(code[i].trim(), 240),
            doc: docBefore(raw, i, DOC_MARKERS),
          });
        }
      }

      if (startDepth === 0) {
        for (const { kind, re } of DECLS) {
          const m = trimmed.match(re);
          if (m) {
            symbols.push({
              name: m[1],
              kind,
              line: i + 1,
              signature: truncate(code[i].trim(), 240),
              doc: docBefore(raw, i, DOC_MARKERS),
            });
            if (kind === 'class' || kind === 'interface') {
              contexts.push({ name: m[1], kind, bodyDepth: startDepth + 1 });
            }
            break;
          }
        }
      }

      // calls-lite (for unresolved-then-resolved call edges)
      CALL_RE.lastIndex = 0;
      let cm;
      while ((cm = CALL_RE.exec(code[i])) !== null) {
        const name = cm[1];
        const last = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
        if (!CONTROL.has(last) && !CALL_KEYWORDS.has(last)) callNames.push(last);
      }
    }

    depth += braceDelta(line);
    while (contexts.length && depth < contexts[contexts.length - 1].bodyDepth) contexts.pop();
  }

  return { symbols, imports, callNames, lines: bare.length };
}
