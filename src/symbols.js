// ctxc symbols — direct query over the symbol index.
import { byString } from './util.js';

export function querySymbols(index, query = '', { kind = null, top = null } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const out = [];
  for (const sym of index.symbols) {
    if (kind && sym.kind !== kind) continue;
    if (q) {
      const hay = `${sym.name} ${sym.qualified} ${sym.path} ${sym.signature || ''}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    out.push(sym);
  }
  out.sort(
    (a, b) => byString(a.path, b.path) || a.line - b.line || byString(a.name, b.name)
  );
  return top ? out.slice(0, top) : out;
}

export function formatSymbolsText(symbols) {
  if (!symbols.length) return 'No symbols matched.';
  return symbols
    .map((s) => `${s.path}:${s.line}  ${s.kind}  ${s.qualified}${s.signature ? `  — ${s.signature}` : ''}`)
    .join('\n');
}

export function formatSymbolsJson(symbols) {
  return JSON.stringify(symbols, null, 2);
}
