// BM25-lite retrieval over symbols.json.
import { tokenize, byString } from './util.js';

const K1 = 1.2;
const B = 0.75;

function fieldTokens(text) {
  return tokenize(text);
}

/**
 * score(symbol, queryTokens, stats) — field weights: name/qualified 3, signature 2, doc 1.
 * Returns { score, matched } where matched counts distinct query terms hit.
 */
function bm25Symbol(sym, qTokens, stats, idf) {
  const fields = [
    { text: `${sym.name} ${sym.qualified}`, weight: 3 },
    { text: sym.signature || '', weight: 2 },
    { text: sym.doc || '', weight: 1 },
  ];
  let score = 0;
  let matched = 0;
  for (const f of fields) {
    const toks = fieldTokens(f.text);
    if (!toks.length) continue;
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    const len = toks.length;
    for (const q of qTokens) {
      const n = tf.get(q);
      if (!n) continue;
      matched++;
      const termIdf = idf.get(q) ?? 1;
      const denom = n + K1 * (1 - B + (B * len) / (stats.avgLen || 1));
      score += f.weight * termIdf * ((n * (K1 + 1)) / denom);
    }
  }
  return { score, matched };
}

export function loadIndex(symbolsJsonText) {
  const data = JSON.parse(symbolsJsonText);
  return {
    specVersion: data.specVersion ?? 1,
    symbols: data.symbols || [],
    edges: data.edges || [],
    files: data.files || [],
  };
}

export function search(index, query, { top = 8, kind = null, scope = null } = {}) {
  const qTokens = tokenize(query);
  const symbols = index.symbols;
  const n = symbols.length;
  if (!qTokens.length || !n) return [];

  // document frequency per query term + average field length proxy
  const df = new Map();
  for (const q of qTokens) df.set(q, 0);
  let totalLen = 0;
  for (const sym of symbols) {
    const all = new Set(
      tokenize(`${sym.name} ${sym.qualified} ${sym.signature || ''} ${sym.doc || ''}`)
    );
    for (const q of qTokens) if (all.has(q)) df.set(q, (df.get(q) || 0) + 1);
    totalLen += all.size;
  }
  const avgLen = totalLen / n || 1;
  const idf = new Map();
  for (const q of qTokens) {
    const d = df.get(q) || 0;
    idf.set(q, Math.log(1 + (n - d + 0.5) / (d + 0.5)));
  }
  const stats = { avgLen };

  const exactQuery = query.trim().toLowerCase();
  const results = [];
  for (const sym of symbols) {
    if (kind && sym.kind !== kind) continue;
    if (scope && !scopeRe(scope).test(sym.path)) continue;
    const { score: base, matched } = bm25Symbol(sym, qTokens, stats, idf);
    if (!base && !matched) {
      // still allow exact qualified-name hit with zero BM25
      if (!(sym.qualified.toLowerCase() === exactQuery)) continue;
    }
    let score = base;
    const q = sym.qualified.toLowerCase();
    const name = sym.name.toLowerCase();
    if (q === exactQuery) score = score * 10 + 10;
    else if (name === exactQuery) score = score * 5 + 5;
    else if (q.endsWith('.' + exactQuery)) score = score * 2;
    if (score <= 0) continue;
    results.push({
      symbol: sym,
      score,
      matched,
      snippet: sym.signature || (sym.doc ? sym.doc.split(/[.\n]/)[0] : ''),
    });
  }
  results.sort((a, b) => b.score - a.score || byString(a.symbol.qualified, b.symbol.qualified));
  return results.slice(0, top);
}

function scopeRe(glob) {
  // Path scope: '**' crosses segments ('src/**' matches src/a/b.js),
  // '*' stays within one segment, '?' matches exactly one non-separator
  // character, and [...] is a character class.
  const g = String(glob).replace(/\\/g, '/');
  let out = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        if (g[i + 2] === '/') {
          out += '(?:.*/)?'; // '**/' matches zero or more whole segments
          i += 2;
        } else {
          out += '.*';
          i++;
        }
      } else {
        out += '[^/]*';
      }
    } else if (c === '?') {
      out += '[^/]';
    } else if (c === '[') {
      const end = g.indexOf(']', i + 1);
      if (end > i + 1) {
        out += g.slice(i, end + 1).replace(/\\/g, '\\\\');
        i = end;
      } else {
        out += '\\[';
      }
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  // Match at path boundaries: 'auth' hits src/auth/login.ts and src/auth.js,
  // but 'lib' does not hit mylib/x.js.
  return new RegExp(`(^|/)${out}($|/|\\.)`);
}

export function formatText(results) {
  if (!results.length) return 'No matching symbols found.';
  return results
    .map((r, i) => {
      const s = r.symbol;
      const head = `${s.path}:${s.line}`;
      const meta = `${s.kind} ${s.qualified} (score ${r.score.toFixed(2)})`;
      const snippet = r.snippet ? `\n    ${r.snippet}` : '';
      return `${i + 1}. ${head}  ${meta}${snippet}`;
    })
    .join('\n');
}

export function formatJson(results) {
  return JSON.stringify(
    results.map((r) => ({
      path: r.symbol.path,
      line: r.symbol.line,
      kind: r.symbol.kind,
      name: r.symbol.name,
      qualified: r.symbol.qualified,
      score: Number(r.score.toFixed(4)),
      snippet: r.snippet || null,
    })),
    null,
    2
  );
}
