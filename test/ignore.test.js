import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIgnore, IgnoreSet, ignoreSetFromText, globToRegexSource } from '../src/ignore.js';

function set(text) {
  return ignoreSetFromText(text);
}

test('globToRegexSource handles basic wildcards', () => {
  assert.ok(new RegExp(globToRegexSource('a*b')).test('axxb'));
  assert.ok(!new RegExp('^' + globToRegexSource('a*b') + '$').test('axx/b'));
  assert.ok(new RegExp('^' + globToRegexSource('**/x.js') + '$').test('a/b/x.js'));
});

test('plain filename pattern matches at any depth', () => {
  const s = set('*.log');
  assert.equal(s.match('debug.log', false), true);
  assert.equal(s.match('deep/nested/debug.log', false), true);
  assert.equal(s.match('debug.txt', false), null);
});

test('directory-only pattern ignores contents but not same-named file', () => {
  const s = set('build/');
  assert.equal(s.match('build', true), true);
  assert.equal(s.match('build/out.js', false), true);
  assert.equal(s.match('build', false), null);
});

test('anchored pattern matches only at root', () => {
  const s = set('/dist');
  assert.equal(s.match('dist', true), true);
  assert.equal(s.match('dist/bundle.js', false), true);
  assert.equal(s.match('src/dist', true), null);
  assert.equal(s.match('src/dist/x.js', false), null);
});

test('** matches across directories', () => {
  const s = set('**/generated');
  assert.equal(s.match('generated', true), true);
  assert.equal(s.match('a/generated', true), true);
  assert.equal(s.match('a/b/c/generated', true), true);
  assert.equal(s.match('a/generatedx', true), null);
});

test('middle ** with file pattern', () => {
  const s = set('logs/**/*.txt');
  assert.equal(s.match('logs/app.txt', false), true);
  assert.equal(s.match('logs/2024/app.txt', false), true);
  assert.equal(s.match('logs/deep/2024/app.txt', false), true);
  assert.equal(s.match('logs/app.log', false), null);
});

test('trailing ** matches everything inside', () => {
  const s = set('vendor/**');
  assert.equal(s.match('vendor', true), null);
  assert.equal(s.match('vendor/a.js', false), true);
  assert.equal(s.match('vendor/a/b.js', false), true);
});

test('negation re-includes a file', () => {
  const s = set('*.log\n!keep.log');
  assert.equal(s.match('keep.log', false), false);
  assert.equal(s.match('other.log', false), true);
});

test('negation order matters: last rule wins', () => {
  const a = set('!keep.log\n*.log');
  assert.equal(a.match('keep.log', false), true);
  const b = set('*.log\n!keep.log');
  assert.equal(b.match('keep.log', false), false);
});

test('cannot re-include below an excluded directory', () => {
  const s = set('node_modules/\n!node_modules/keep.js');
  assert.equal(s.match('node_modules', true), true);
  assert.equal(s.match('node_modules/keep.js', false), true); // still ignored
});

test('comments and blank lines are skipped', () => {
  const s = set('# a comment\n\n   \n*.tmp');
  assert.equal(s.rules.length, 1);
  assert.equal(s.match('x.tmp', false), true);
});

test('escaped hash is a literal pattern', () => {
  const s = set('\\#literal');
  assert.equal(s.match('#literal', false), true);
});

test('character classes work', () => {
  const s = set('file[0-9].txt');
  assert.equal(s.match('file7.txt', false), true);
  assert.equal(s.match('filex.txt', false), null);
});

test('parseIgnore preserves rule order and skips empties', () => {
  const rules = parseIgnore('a\n\n# c\n!b');
  assert.equal(rules.length, 2);
  assert.equal(rules[0].negate, false);
  assert.equal(rules[1].negate, true);
});

test('unknown paths return null (no opinion)', () => {
  const s = set('*.log');
  assert.equal(s.match('src/app.js', false), null);
});

test('re-included files under an excluded directory stay ignored', () => {
  const t = set('dist/\n!dist/keep/\ndist/keep/x.js');
  assert.equal(t.match('dist', true), true);
  assert.equal(t.match('dist/keep/x.js', false), true); // dist/ excluded => cannot re-include
});

test('IgnoreSet can be constructed from rule list', () => {
  const s = new IgnoreSet(parseIgnore('*.a'));
  assert.equal(s.match('x.a', false), true);
});
