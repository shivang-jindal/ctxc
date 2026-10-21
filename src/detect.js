// Repo-shape detection: project metadata, entry points, tests, lint, CI, naming.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toPosix, byString, sortedCounts, caseStyle, splitIdentifier } from './util.js';

export async function loadProjectMeta(root) {
  const meta = { name: null, description: null, packageJson: null, buildCommands: [], testCommands: [] };

  try {
    const text = await readFile(join(root, 'package.json'), 'utf8');
    const pkg = JSON.parse(text);
    meta.packageJson = pkg;
    meta.name = typeof pkg.name === 'string' ? pkg.name : null;
    meta.description = typeof pkg.description === 'string' ? pkg.description : null;
    const scripts = pkg.scripts || {};
    if (scripts.build) meta.buildCommands.push('npm run build');
    if (scripts.test) meta.testCommands.push('npm test');
  } catch {
    // absent or invalid package.json
  }

  if (!meta.description) {
    try {
      const text = await readFile(join(root, 'pyproject.toml'), 'utf8');
      const proj = text.match(/\[project\][\s\S]*?^name\s*=\s*"([^"]+)"/m);
      const desc = text.match(/\[project\][\s\S]*?^description\s*=\s*"([^"]+)"/m);
      const poetry = text.match(/\[tool\.poetry\][\s\S]*?^name\s*=\s*"([^"]+)"/m);
      const poetryDesc = text.match(/\[tool\.poetry\][\s\S]*?^description\s*=\s*"([^"]+)"/m);
      meta.name = meta.name || (proj && proj[1]) || (poetry && poetry[1]) || null;
      meta.description = (desc && desc[1]) || (poetryDesc && poetryDesc[1]) || null;
      if (/pytest/.test(text)) meta.testCommands.push('pytest');
    } catch {
      // absent
    }
  }

  if (!meta.name || !meta.description) {
    try {
      const text = await readFile(join(root, 'Cargo.toml'), 'utf8');
      const name = text.match(/\[package\][\s\S]*?^name\s*=\s*"([^"]+)"/m);
      const desc = text.match(/\[package\][\s\S]*?^description\s*=\s*"([^"]+)"/m);
      meta.name = meta.name || (name && name[1]) || null;
      meta.description = meta.description || (desc && desc[1]) || null;
      meta.buildCommands.push('cargo build');
      meta.testCommands.push('cargo test');
    } catch {
      // absent
    }
  }

  if (!meta.name) {
    try {
      const text = await readFile(join(root, 'go.mod'), 'utf8');
      const mod = text.match(/^module\s+(\S+)/m);
      meta.name = mod ? mod[1] : null;
      meta.buildCommands.push('go build ./...');
      meta.testCommands.push('go test ./...');
    } catch {
      // absent
    }
  }

  return meta;
}

/** Entry points from manifest + language markers + go/rust `main` symbols. */
export function detectEntryPoints({ meta, contents, symbols = [] }) {
  const points = [];
  const pkg = meta.packageJson;
  if (pkg) {
    const add = (rel, label) => {
      if (typeof rel === 'string' && rel) points.push({ path: toPosix(rel), line: null, label });
    };
    if (pkg.bin) {
      if (typeof pkg.bin === 'string') add(pkg.bin, 'package.json bin');
      else if (typeof pkg.bin === 'object') {
        for (const name of Object.keys(pkg.bin).sort(byString)) add(pkg.bin[name], `package.json bin (${name})`);
      }
    }
    if (pkg.main) add(pkg.main, 'package.json main');
  }
  for (const [rel, content] of contents) {
    const lang = rel.match(/\.(py|pyi)$/);
    if (lang) {
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (/if\s+__name__\s*==\s*['"]__main__['"]/.test(lines[i])) {
          points.push({ path: rel, line: i + 1, label: "python __main__ guard" });
          break;
        }
      }
    }
  }
  for (const sym of symbols) {
    if (sym.kind === 'function' && sym.name === 'main') {
      if (sym.path.endsWith('.go')) {
        points.push({ path: sym.path, line: sym.line, label: 'func main (go)' });
      } else if (sym.path.endsWith('.rs')) {
        points.push({ path: sym.path, line: sym.line, label: 'fn main (rust)' });
      }
    }
  }
  points.sort((a, b) => byString(a.path, b.path) || (a.line || 0) - (b.line || 0));
  return points;
}

const TEST_DIR_NAMES = new Set(['test', 'tests', '__tests__', 'spec', 'specs']);

export function analyzeTests(files) {
  const testFiles = files.filter((f) => isTestPath(f.path));
  const dirs = new Map();
  const patterns = new Map();
  for (const f of testFiles) {
    const top = f.path.includes('/') ? f.path.slice(0, f.path.indexOf('/')) : '.';
    if (TEST_DIR_NAMES.has(f.path.split('/').find((seg) => TEST_DIR_NAMES.has(seg)))) {
      dirs.set(top, (dirs.get(top) || 0) + 1);
    }
    for (const [name, re] of [
      ['*.test.*', /\.test\.[a-z]+$/i],
      ['*.spec.*', /\.spec\.[a-z]+$/i],
      ['test_*.py', /(^|\/)test_[\w]+\.py$/],
      ['*_test.go', /_test\.go$/],
      ['*_test.rs', /_test\.rs$/],
    ]) {
      if (re.test(f.path)) patterns.set(name, (patterns.get(name) || 0) + 1);
    }
  }
  const runners = new Set();
  for (const f of files) {
    if (/(^|\/)jest\.config\.[cm]?[jt]s$/.test(f.path)) runners.add('jest');
    if (/(^|\/)vitest\.config\.[cm]?[jt]s$/.test(f.path)) runners.add('vitest');
    if (/(^|\/)(pytest\.ini|tox\.ini|conftest\.py)$/.test(f.path)) runners.add('pytest');
  }
  const coverage = files
    .map((f) => f.path)
    .filter((p) =>
      /(^|\/)(\.nycrc(\.json)?|\.coveragerc|codecov\.ya?ml|coverage\.config\.[cm]?js)$/.test(p)
    )
    .sort(byString);
  return {
    testFiles: testFiles.map((f) => f.path).sort(byString),
    dirs: sortedCounts(dirs),
    patterns: sortedCounts(patterns),
    runners: [...runners].sort(byString),
    coverage,
  };
}

export function isTestPath(path) {
  const p = toPosix(path);
  return (
    /\.(test|spec)\.[a-z]+$/i.test(p) ||
    /(^|\/)test_[\w.-]+\.py$/.test(p) ||
    /_test\.go$/.test(p) ||
    /_test\.rs$/.test(p) ||
    p
      .split('/')
      .some(
        (seg) => TEST_DIR_NAMES.has(seg) && /\.(js|jsx|ts|tsx|mjs|cjs|py|go|rs)$/i.test(p)
      )
  );
}

export function detectLintFiles(files) {
  const patterns = [
    [/^\.eslintrc(\.\w+)?$/, 'eslint'],
    [/^eslint\.config\.[cm]?[jt]s$/, 'eslint'],
    [/^\.prettierrc(\.\w+)?$/, 'prettier'],
    [/^prettier\.config\.[cm]?[jt]s$/, 'prettier'],
    [/^biome\.json$/, 'biome'],
    [/^ruff\.toml$|^\.ruff\.toml$/, 'ruff'],
    [/^\.golangci\.ya?ml$/, 'golangci-lint'],
    [/^rustfmt\.toml$|^\.rustfmt\.toml$/, 'rustfmt'],
    [/^\.editorconfig$/, 'editorconfig'],
  ];
  const present = new Map();
  for (const f of files) {
    const base = f.path.split('/').pop();
    for (const [re, name] of patterns) {
      if (re.test(base)) present.set(name, (present.get(name) || 0) + 1);
    }
  }
  return [...present.keys()].sort(byString);
}

/** Workflow name -> step count, from .github/workflows/*.{yml,yaml}. */
export function detectCI(contents) {
  const workflows = [];
  for (const [rel, content] of contents) {
    if (!/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(rel)) continue;
    const lines = content.split(/\r?\n/);
    let stepsIndent = -1;
    let steps = 0;
    for (const line of lines) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const indent = line.match(/^ */)[0].length;
      if (/^steps:\s*$/.test(line.trim()) && /^\s+/.test(line)) {
        stepsIndent = indent;
        continue;
      }
      if (stepsIndent >= 0) {
        if (indent <= stepsIndent) stepsIndent = -1;
        else if (/^\s*-\s+\S/.test(line)) steps++;
      }
    }
    workflows.push({ path: rel, steps });
  }
  workflows.sort((a, b) => byString(a.path, b.path));
  return workflows;
}

/** Naming dominance report: style -> counts across symbol names. */
export function namingReport(symbols) {
  const perKind = new Map();
  for (const sym of symbols) {
    if (sym.name.length < 2) continue;
    if (!perKind.has(sym.kind)) perKind.set(sym.kind, new Map());
    const counts = perKind.get(sym.kind);
    const style = caseStyle(sym.name);
    counts.set(style, (counts.get(style) || 0) + 1);
  }
  const rows = [];
  for (const kind of [...perKind.keys()].sort(byString)) {
    const counts = perKind.get(kind);
    const ranked = sortedCounts(counts);
    const total = ranked.reduce((a, [, c]) => a + c, 0);
    const [top, topCount] = ranked[0];
    rows.push({ kind, style: top, matched: topCount, total });
  }
  return rows;
}

/** Import style counts per language family. */
export function importStyleReport(importEdges, languageByPath) {
  const counts = new Map(); // lang family -> {relative, external}
  for (const e of importEdges) {
    if (e.kind !== 'imports') continue;
    const lang = languageByPath.get(e.from) || 'other';
    const family = lang === 'javascript' || lang === 'typescript' ? 'javascript/typescript' : lang;
    if (!counts.has(family)) counts.set(family, { relative: 0, external: 0 });
    const c = counts.get(family);
    if (family === 'javascript/typescript') {
      if (String(e.to).startsWith('.')) c.relative++;
      else c.external++;
    } else if (family === 'python') {
      if (String(e.to).startsWith('.')) c.relative++;
      else c.external++;
    } else {
      c.external++;
    }
  }
  const rows = [];
  for (const family of [...counts.keys()].sort(byString)) {
    const c = counts.get(family);
    rows.push({ family, ...c });
  }
  return rows;
}

export { splitIdentifier };
