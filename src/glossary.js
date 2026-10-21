// glossary.md renderer: domain terms from identifier tokens + docs.
import { splitIdentifier, byString } from './util.js';

const STOPWORDS = new Set([
  // generic english
  'the', 'and', 'for', 'with', 'this', 'that', 'these', 'those', 'from', 'into',
  'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'not', 'but',
  'all', 'any', 'can', 'her', 'his', 'its', 'our', 'your', 'who', 'what',
  'when', 'where', 'how', 'why', 'will', 'would', 'should', 'could', 'may',
  'might', 'must', 'than', 'then', 'also', 'more', 'most', 'some', 'such',
  'only', 'same', 'own', 'too', 'very', 'just', 'about', 'above', 'after',
  'again', 'there', 'here', 'each', 'other', 'which', 'while', 'because',
  'until', 'under', 'between', 'both', 'does', 'done', 'you', 'they', 'them',
  'our', 'out', 'off', 'once', 'every', 'whether', 'within', 'without',
  // generic code words
  'get', 'set', 'add', 'run', 'use', 'used', 'make', 'makes', 'need', 'needs',
  'returns', 'return', 'accepts', 'takes', 'given', 'like', 'via', 'per',
  'true', 'false', 'null', 'none', 'self', 'super', 'new', 'old', 'first',
  'last', 'next', 'prev', 'value', 'values', 'data', 'item', 'items', 'entry',
  'entries', 'index', 'key', 'keys', 'type', 'types', 'name', 'names', 'path',
  'paths', 'file', 'files', 'line', 'lines', 'code', 'func', 'function',
  'functions', 'method', 'methods', 'class', 'classes', 'struct', 'module',
  'modules', 'package', 'packages', 'import', 'imports', 'export', 'exports',
  'const', 'let', 'var', 'static', 'public', 'private', 'default', 'config',
  'args', 'arg', 'params', 'param', 'str', 'int', 'bool', 'void', 'async',
  'await', 'main', 'init', 'test', 'tests', 'spec', 'docs', 'readme', 'doc',
  'string', 'number', 'object', 'array', 'list', 'map', 'error', 'errors',
  'handle', 'handler', 'handlers', 'create', 'update', 'delete', 'remove',
  'check', 'checks', 'load', 'loads', 'parse', 'parses', 'build', 'built',
]);

function docTokens(doc) {
  if (!doc) return [];
  return String(doc)
    .toLowerCase()
    .match(/[a-z][a-z0-9_-]{1,}/g) || [];
}

/**
 * Score: freq * 2 when the term appears in BOTH identifiers and docs,
 * else freq when in identifiers only. Terms need >= 2 identifier hits or
 * >= 1 identifier hit + a doc hit. Deterministic ordering.
 */
export function computeGlossary(symbols, limit = 20) {
  const idFreq = new Map();
  const idPaths = new Map();
  const docFreq = new Map();
  const docExample = new Map(); // term -> first doc sentence containing it
  const pathTermDocs = new Map(); // term -> first path where it appears in a doc

  for (const sym of symbols) {
    const seenInDoc = new Set();
    for (const tok of splitIdentifier(sym.name)) {
      if (STOPWORDS.has(tok) || tok.length < 3) continue;
      idFreq.set(tok, (idFreq.get(tok) || 0) + 1);
      if (!idPaths.has(tok)) idPaths.set(tok, new Set());
      idPaths.get(tok).add(sym.path);
    }
    for (const tok of docTokens(sym.doc)) {
      if (STOPWORDS.has(tok) || tok.length < 3) continue;
      docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
      if (!seenInDoc.has(tok)) {
        seenInDoc.add(tok);
        if (!pathTermDocs.has(tok)) pathTermDocs.set(tok, sym.path);
      }
    }
  }

  const rows = [];
  for (const [term, idCount] of idFreq) {
    const docCount = docFreq.get(term) || 0;
    const both = docCount > 0;
    if (idCount < 2 && !both) continue;
    const score = idCount * (both ? 2 : 1) + docCount;
    const paths = [...(idPaths.get(term) || [])].sort(byString);
    const docPaths = pathTermDocs.get(term);
    const allPaths = [...new Set([...paths, ...(docPaths ? [docPaths] : [])])].sort(byString);
    rows.push({
      term,
      count: idCount + docCount,
      score,
      idCount,
      docCount,
      examples: allPaths.slice(0, 3),
    });
  }
  rows.sort((a, b) => b.score - a.score || b.count - a.count || byString(a.term, b.term));
  return rows.slice(0, limit);
}

export function renderGlossary(symbols, { limit = 20 } = {}) {
  const rows = computeGlossary(symbols, limit);
  const out = ['# Glossary', ''];
  out.push(
    'Domain terms ranked by how often they appear across identifier names and documentation (both-weighted).'
  );
  out.push('');
  if (!rows.length) {
    out.push('No domain terms detected.');
    out.push('');
    return out.join('\n');
  }
  out.push('| term | count | examples |');
  out.push('|------|-------|----------|');
  for (const row of rows) {
    out.push(`| ${row.term} | ${row.count} | ${row.examples.join(', ')} |`);
  }
  out.push('');
  return out.join('\n');
}
