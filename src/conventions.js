// conventions.md renderer: commit style, branches, errors, tests, naming,
// imports, lint, CI — each with evidence, absent ones listed explicitly.
import { byString, sortedCounts } from './util.js';
import {
  analyzeTests,
  detectCI,
  detectLintFiles,
  importStyleReport,
  namingReport,
} from './detect.js';

export const CONVENTIONAL_RE =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert|deps|improvement)(\([^\)]*\))?!?:\s+\S/i;

function commentFreeLines(content) {
  return String(content)
    .split(/\r?\n/)
    .filter((l) => {
      const t = l.trim();
      return t && !t.startsWith('//') && !t.startsWith('#') && !t.startsWith('*') && !t.startsWith('/*');
    });
}

function countMatching(lines, re) {
  let n = 0;
  for (const l of lines) if (re.test(l)) n++;
  return n;
}

export function commitStyleSection(subjects) {
  const out = [];
  if (subjects === null) {
    out.push('## Commit style');
    out.push('');
    out.push('not detected (not a git repository — commit history unavailable)');
    out.push('');
    return { text: out.join('\n'), detected: false };
  }
  if (!subjects.length) {
    out.push('## Commit style');
    out.push('');
    out.push('not detected (no commits found)');
    out.push('');
    return { text: out.join('\n'), detected: false };
  }
  const matched = [];
  for (const s of subjects) {
    const m = s.match(CONVENTIONAL_RE);
    if (m) matched.push(m[1].toLowerCase());
  }
  const ratio = matched.length / subjects.length;
  out.push('## Commit style');
  out.push('');
  if (ratio >= 0.6) {
    out.push(
      `detected: Conventional Commits (${matched.length}/${subjects.length} subjects matched; threshold 60%)`
    );
    const counts = new Map();
    for (const t of matched) counts.set(t, (counts.get(t) || 0) + 1);
    const breakdown = sortedCounts(counts)
      .map(([t, c]) => `${t} (${c})`)
      .join(', ');
    out.push('');
    out.push(`Evidence by type: ${breakdown}`);
  } else {
    out.push(`not detected (${matched.length}/${subjects.length} subjects match Conventional Commits)`);
  }
  out.push('');
  return { text: out.join('\n'), detected: ratio >= 0.6 };
}

export function branchNamingSection(branches) {
  const out = ['## Branch naming', ''];
  if (branches === null) {
    out.push('not detected (not a git repository — branch list unavailable)');
    out.push('');
    return { text: out.join('\n'), detected: false };
  }
  if (!branches.length) {
    out.push('not detected (no local branches)');
    out.push('');
    return { text: out.join('\n'), detected: false };
  }
  const prefixes = new Map();
  for (const b of branches) {
    const m = b.match(/^([a-z]+)[/-]/i);
    const key = m ? m[1].toLowerCase() + '/' : '(no prefix)';
    prefixes.set(key, (prefixes.get(key) || 0) + 1);
  }
  const ranked = sortedCounts(prefixes);
  const [top, topCount] = ranked[0];
  const ratio = topCount / branches.length;
  if (ratio >= 0.6 && top !== '(no prefix)') {
    out.push(`detected: ${top}* branches (${topCount}/${branches.length} of recent branches; threshold 60%)`);
  } else {
    out.push(`not detected (no dominant prefix; best candidate ${top} at ${topCount}/${branches.length})`);
  }
  out.push('');
  out.push(
    `Evidence: ${ranked.map(([p, c]) => `${p} ${c}`).join(', ')}`
  );
  out.push('');
  return { text: out.join('\n'), detected: ratio >= 0.6 && top !== '(no prefix)' };
}

export function errorHandlingSection({ files, contents, languageByPath }) {
  const out = ['## Error handling', ''];
  const notes = [];
  const has = (lang) => files.some((f) => languageByPath.get(f.path) === lang);
  const linesOf = (lang) =>
    files
      .filter((f) => languageByPath.get(f.path) === lang)
      .flatMap((f) => commentFreeLines(contents.get(f.path) || ''));

  if (has('javascript') || has('typescript')) {
    const lines = [...linesOf('javascript'), ...linesOf('typescript')];
    const tries = countMatching(lines, /\btry\s*\{/);
    const catches = countMatching(lines, /\bcatch\s*\(/) + countMatching(lines, /\.catch\s*\(/);
    const throws = countMatching(lines, /\bthrow\b/);
    notes.push(
      tries || throws
        ? `- javascript/typescript: try/catch + throw (${tries} try blocks, ${catches} catch clauses, ${throws} throw statements)`
        : '- javascript/typescript: not detected (no try/catch or throw found)'
    );
  }
  if (has('python')) {
    const lines = linesOf('python');
    const raises = countMatching(lines, /\braise\b/);
    const trys = countMatching(lines, /\btry\s*:/);
    const excepts = countMatching(lines, /\bexcept\b/);
    notes.push(
      raises || trys
        ? `- python: raise + try/except (${raises} raise statements, ${trys} try blocks, ${excepts} except clauses)`
        : '- python: not detected (no raise or try found)'
    );
  }
  if (has('go')) {
    const lines = linesOf('go');
    const errChecks = countMatching(lines, /\bif\s+err\s*!=\s+nil\b/);
    notes.push(
      errChecks
        ? `- go: explicit error returns (${errChecks} \`if err != nil\` checks)`
        : '- go: not detected (no `if err != nil` checks found)'
    );
  }
  if (has('rust')) {
    const lines = linesOf('rust');
    const results = countMatching(lines, /Result</);
    const tries = countMatching(lines, /\?\s*;/);
    const unwraps = countMatching(lines, /\.\s*(unwrap|expect)\s*\(/);
    notes.push(
      results || tries
        ? `- rust: Result-based errors (${results} Result mentions, ${tries} \`?\` propagations, ${unwraps} unwrap/expect)`
        : '- rust: not detected (no Result usage found)'
    );
  }
  if (!notes.length) out.push('No source files in supported languages.');
  else out.push(...notes);
  out.push('');
  return { text: out.join('\n'), detected: notes.some((n) => !n.includes('not detected')) };
}

export function testLayoutSection(tests, meta) {
  const out = ['## Test layout', ''];
  const detected = tests.testFiles.length > 0;
  if (!detected) {
    out.push('not detected (no test files found)');
    out.push('');
    return { text: out.join('\n'), detected: false };
  }
  out.push(`- Layout: ${tests.testFiles.length} test files`);
  if (tests.dirs.length) out.push(`- Directories: ${tests.dirs.map(([d, c]) => `${d}/ (${c})`).join(', ')}`);
  if (tests.patterns.length) out.push(`- Naming: ${tests.patterns.map(([p, c]) => `${p} × ${c}`).join(', ')}`);
  const runner = [...meta.testCommands, ...tests.runners].join(', ') || 'not detected';
  out.push(`- Runner: ${runner}`);
  out.push(`- Coverage config: ${tests.coverage.length ? tests.coverage.join(', ') : 'none detected'}`);
  out.push('');
  return { text: out.join('\n'), detected: true };
}

export function namingSection(symbols) {
  const out = ['## Naming', ''];
  const rows = namingReport(symbols);
  if (!rows.length) {
    out.push('not detected (no symbols)');
    out.push('');
    return { text: out.join('\n'), detected: false };
  }
  let anyDominant = false;
  for (const r of rows) {
    const pct = Math.round((r.matched / r.total) * 100);
    const dominant = r.total >= 2 && r.matched / r.total >= 0.6;
    if (dominant) anyDominant = true;
    out.push(
      `- ${r.kind}: ${r.style} ${dominant ? 'dominant' : 'mixed'} (${r.matched}/${r.total} = ${pct}%)`
    );
  }
  out.push('');
  return { text: out.join('\n'), detected: anyDominant };
}

export function importsSection(importEdges, languageByPath) {
  const out = ['## Imports', ''];
  const rows = importStyleReport(importEdges, languageByPath);
  if (!rows.length) {
    out.push('not detected (no import edges)');
    out.push('');
    return { text: out.join('\n'), detected: false };
  }
  for (const r of rows) {
    if (r.family === 'go') out.push('- go: module-path imports (no relative imports by language design)');
    else if (r.family === 'rust') out.push('- rust: `use` paths (crate-relative for internal modules)');
    else {
      const total = r.relative + r.external;
      const dominant = total && r.relative / total >= 0.6 ? 'relative imports dominant' : r.external / total >= 0.6 ? 'package imports dominant' : 'mixed';
      out.push(`- ${r.family}: ${dominant} (${r.relative} relative, ${r.external} package/bare)`);
    }
  }
  out.push('');
  return { text: out.join('\n'), detected: true };
}

export function lintSection(files) {
  const out = ['## Lint & format', ''];
  const present = detectLintFiles(files);
  if (present.length) {
    out.push(`detected configs: ${present.join(', ')}`);
  } else {
    out.push('not detected (no lint/format config files found)');
  }
  out.push('');
  return { text: out.join('\n'), detected: present.length > 0 };
}

export function ciSection(contents) {
  const out = ['## CI', ''];
  const workflows = detectCI(contents);
  if (workflows.length) {
    out.push(`GitHub Actions workflows (${workflows.length}):`);
    for (const w of workflows) out.push(`- ${w.path} — ${w.steps} steps`);
  } else {
    out.push('not detected (no .github/workflows files)');
  }
  out.push('');
  return { text: out.join('\n'), detected: workflows.length > 0 };
}

export function renderConventions({
  files,
  contents,
  symbols,
  importEdges,
  languageByPath,
  subjects,
  branches,
  meta,
}) {
  const sections = [
    commitStyleSection(subjects),
    branchNamingSection(branches),
    errorHandlingSection({ files, contents, languageByPath }),
    testLayoutSection(analyzeTests(files), meta),
    namingSection(symbols),
    importsSection(importEdges, languageByPath),
    lintSection(files),
    ciSection(contents),
  ];
  const notDetected = [];
  for (const s of sections) {
    if (!s.detected) {
      const first = s.text.split('\n').find((l) => l.startsWith('not detected')) || 'not detected';
      const heading = s.text.split('\n')[0].replace(/^## /, '');
      notDetected.push(`- ${heading}: ${first.replace(/^not detected/, 'not detected')}`);
    }
  }
  const out = ['# Conventions', ''];
  out.push('Detected from commit history, source patterns and config files. Evidence in parentheses.');
  out.push('');
  for (const s of sections) out.push(s.text.trimEnd(), '');
  out.push('## Not detected', '');
  if (notDetected.length) out.push(...notDetected);
  else out.push('Everything above was detected.');
  out.push('');
  return out.join('\n');
}
