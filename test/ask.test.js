// ask.js --scope globs: '*' stays in a segment, '**' crosses, '?' is one char,
// and a bare word only matches at a path boundary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadIndex, search } from '../src/ask.js';

function index() {
  const mk = (name, path) => ({
    name,
    qualified: `m.${name}`,
    path,
    line: 1,
    kind: 'function',
    signature: `function ${name}()`,
    doc: `widget ${name}`,
  });
  return loadIndex(
    JSON.stringify({
      specVersion: 1,
      symbols: [
        mk('widgetOne', 'src/one.js'),
        mk('widgetTwo', 'src/deep/two.js'),
        mk('widgetThree', 'mylib/auth.js'),
        mk('widgetFour', 'src/auth/login.js'),
        mk('widgetFive', 'src/char1.js'),
      ],
      edges: [],
      files: [],
    })
  );
}

function paths(scope) {
  return search(index(), 'widget', { top: 10, scope })
    .map((r) => r.symbol.path)
    .sort();
}

test('scope: ** crosses path segments', () => {
  assert.deepEqual(paths('src/**'), ['src/auth/login.js', 'src/char1.js', 'src/deep/two.js', 'src/one.js']);
});

test('scope: * stays inside one segment for the wildcard itself', () => {
  assert.deepEqual(paths('src/*.js'), ['src/char1.js', 'src/one.js']);
  assert.deepEqual(paths('src/**/*.js'), ['src/auth/login.js', 'src/char1.js', 'src/deep/two.js', 'src/one.js']);
});

test('scope: ? matches exactly one non-separator character', () => {
  assert.deepEqual(paths('src/char?.js'), ['src/char1.js']);
  assert.deepEqual(paths('src/char.js'), []);
});

test('scope: a bare word matches at a path boundary only', () => {
  assert.deepEqual(paths('auth'), ['mylib/auth.js', 'src/auth/login.js']);
  assert.deepEqual(paths('lib'), []);
});
