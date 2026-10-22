// Import resolution, call-edge resolution, communities, hotspots.
import { posixJoin, toPosix, byString, stableJson } from './util.js';
import { resolutionVariants } from './languages.js';

function dirname(rel) {
  const p = toPosix(rel);
  return p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
}

function specCandidates(fromRel, spec, language, knownSet) {
  const s = toPosix(spec).replace(/[?#].*$/, '').trim();
  if (!s) return [];
  const bases = [];

  if (language === 'python') {
    const dots = /^[.]+/.exec(s);
    const dotCount = dots ? dots[0].length : 0;
    const rest = s.slice(dotCount).replace(/\./g, '/');
    if (dotCount > 0) {
      let base = dirname(fromRel);
      for (let i = 1; i < dotCount; i++) base = base.includes('/') ? base.slice(0, base.lastIndexOf('/')) : '';
      bases.push(base ? base + '/' + rest : rest);
    } else {
      bases.push(rest);
    }
  } else if (language === 'go' || language === 'rust') {
    let p = s.replace(/::/g, '/');
    if (language === 'rust') {
      if (p.startsWith('crate/')) p = p.slice('crate/'.length);
      else if (p.startsWith('self/')) p = (dirname(fromRel) ? dirname(fromRel) + '/' : '') + p.slice('self/'.length);
      else if (p.startsWith('super/')) {
        let base = dirname(fromRel);
        base = base.includes('/') ? base.slice(0, base.lastIndexOf('/')) : '';
        p = (base ? base + '/' : '') + p.slice('super/'.length);
      }
    }
    if (!s.startsWith('.') && !p.startsWith('/') && language === 'go') {
      // module-path import: progressively drop leading segments
      const parts = p.split('/');
      for (let drop = 0; drop < parts.length && drop <= 3; drop++) {
        bases.push(parts.slice(drop).join('/'));
      }
    } else if (s.startsWith('.')) {
      bases.push(posixJoin(fromRel, p));
    } else {
      bases.push(p);
      // rust: also try relative to the file (same-module paths)
      const local = posixJoin(fromRel, p);
      if (local !== p) bases.push(local);
    }
  } else {
    // javascript / typescript
    if (s.startsWith('.')) bases.push(posixJoin(fromRel, s));
    else bases.push(s); // bare specifier — try as root-relative (aliases)
  }

  for (const base of bases) {
    for (const variant of resolutionVariants(base)) {
      if (knownSet.has(variant)) return variant;
    }
  }
  return null;
}

export function resolveImportEdges(records, languageByPath) {
  const knownSet = new Set(records.map((r) => r.rel));
  const edges = [];
  const seen = new Set();
  for (const rec of records) {
    for (const spec of rec.imports || []) {
      const to = specCandidates(rec.rel, spec, languageByPath.get(rec.rel), knownSet);
      const key = `${rec.rel}\u0000${to || spec}\u0000imports`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        from: rec.rel,
        to: to || spec,
        kind: 'imports',
        resolved: Boolean(to),
      });
    }
  }
  edges.sort((a, b) => byString(a.from, b.from) || byString(a.to, b.to) || byString(a.kind, b.kind));
  return edges;
}

export function resolveCallEdges(records, symbols, maxPerFile = 40) {
  const byName = new Map(); // name -> [qualified] sorted
  const byFile = new Map(); // path -> Set(name)
  const symByQ = new Map(); // qualified -> symbol
  for (const sym of symbols) {
    symByQ.set(sym.qualified, sym);
    if (!byName.has(sym.name)) byName.set(sym.name, []);
    byName.get(sym.name).push(sym.qualified);
    if (!byFile.has(sym.path)) byFile.set(sym.path, new Set());
    byFile.get(sym.path).add(sym.name);
  }
  for (const list of byName.values()) list.sort(byString);

  const importTargets = new Map(); // from path -> Set(target paths)
  for (const rec of records) {
    const targets = new Set();
    for (const imp of rec.resolvedImports || []) targets.add(imp);
    importTargets.set(rec.rel, targets);
  }

  const edges = [];
  const seen = new Set();
  for (const rec of records) {
    const names = [...new Set(rec.callNames || [])].sort(byString).slice(0, maxPerFile);
    const imported = importTargets.get(rec.rel) || new Set();
    for (const name of names) {
      const candidates = byName.get(name);
      if (!candidates) continue;
      let chosen = candidates.find((q) => symByQ.get(q) && symByQ.get(q).path === rec.rel);
      if (!chosen) {
        chosen = candidates.find((q) => symByQ.get(q) && imported.has(symByQ.get(q).path));
      }
      if (!chosen) chosen = candidates[0];
      const key = `${rec.rel}\u0000${chosen}\u0000calls`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ from: rec.rel, to: chosen, kind: 'calls', resolved: true });
    }
  }
  edges.sort((a, b) => byString(a.from, b.from) || byString(a.to, b.to) || byString(a.kind, b.kind));
  return edges;
}

/**
 * Exportable import graph built from a loaded .ctx/symbols.json index.
 * Nodes are the indexed files; edges are the resolved import edges only
 * (unresolved specifiers are not files, so they never become nodes).
 * Deterministic ordering: nodes by id, edges by (from, to).
 */
export function graphFromIndex(index) {
  const nodes = index.files
    .map((f) => ({ id: f.path, path: f.path, loc: f.loc }))
    .sort((a, b) => byString(a.id, b.id));
  const edges = index.edges
    .filter((e) => e.kind === 'imports' && e.resolved)
    .map((e) => ({ from: e.from, to: e.to }))
    .sort((a, b) => byString(a.from, b.from) || byString(a.to, b.to));
  return { nodes, edges };
}

/** Deterministic JSON rendering of a graph (2-space indent + trailing newline). */
export function graphToJson(graph) {
  return stableJson(graph);
}

/** Quote a DOT identifier, escaping backslashes and quotes. */
function dotQuote(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/** Render a graph as DOT: `digraph ctx { "a" -> "b"; }`. */
export function graphToDot(graph) {
  const lines = ['digraph ctx {'];
  for (const e of graph.edges) lines.push(`  ${dotQuote(e.from)} -> ${dotQuote(e.to)};`);
  lines.push('}');
  return lines.join('\n') + '\n';
}

/** Connected components over resolved import edges. Deterministic ordering. */
export function communities(edges, allPaths) {
  const adj = new Map();
  for (const p of allPaths) adj.set(p, new Set());
  for (const e of edges) {
    if (e.kind !== 'imports' || !e.resolved) continue;
    if (!adj.has(e.from) || !adj.has(e.to)) continue;
    adj.get(e.from).add(e.to);
    adj.get(e.to).add(e.from);
  }
  const seen = new Set();
  const comps = [];
  const nodes = [...adj.keys()].sort(byString);
  for (const node of nodes) {
    if (seen.has(node)) continue;
    const comp = [];
    const stack = [node];
    seen.add(node);
    while (stack.length) {
      const cur = stack.pop();
      comp.push(cur);
      const neighbors = [...adj.get(cur)].sort(byString);
      for (const nb of neighbors) {
        if (!seen.has(nb)) {
          seen.add(nb);
          stack.push(nb);
        }
      }
    }
    comp.sort(byString);
    comps.push(comp);
  }
  comps.sort((a, b) => b.length - a.length || byString(a[0], b[0]));
  const linked = comps.filter((c) => c.length > 1);
  const isolated = comps.filter((c) => c.length === 1).length;
  return { components: linked, isolated };
}

/**
 * Hotspot ranking: score = wDegree*norm(inDegree) + wSize*norm(log loc)
 * (+ wChurn*norm(churn) when churn data is available). Deterministic ties.
 */
export function hotspots({ files, importEdges, churn }) {
  const inDegree = new Map();
  const importerSets = new Map();
  for (const e of importEdges) {
    if (e.kind !== 'imports' || !e.resolved) continue;
    if (!importerSets.has(e.to)) importerSets.set(e.to, new Set());
    importerSets.get(e.to).add(e.from);
  }
  for (const [p, set] of importerSets) inDegree.set(p, set.size);

  const maxDegree = Math.max(1, ...inDegree.values());
  const maxLoc = Math.max(1, ...files.map((f) => f.loc));
  const maxChurn = churn ? Math.max(1, ...churn.values()) : 1;
  const logMax = Math.log1p(maxLoc);

  const rows = files.map((f) => {
    const degree = inDegree.get(f.path) || 0;
    const churnN = churn ? churn.get(f.path) || 0 : 0;
    const sizeNorm = Math.log1p(f.loc) / logMax;
    let score;
    if (churn) {
      score = 0.45 * (degree / maxDegree) + 0.25 * sizeNorm + 0.3 * (churnN / maxChurn);
    } else {
      score = 0.6 * (degree / maxDegree) + 0.4 * sizeNorm;
    }
    return { path: f.path, degree, loc: f.loc, churn: churn ? churnN : null, score };
  });
  rows.sort((a, b) => b.score - a.score || byString(a.path, b.path));
  return rows;
}
