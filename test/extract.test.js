import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractJavaScript } from '../src/extract/javascript.js';
import { extractPython } from '../src/extract/python.js';
import { extractGo } from '../src/extract/go.js';
import { extractRust } from '../src/extract/rust.js';

function names(symbols) {
  return symbols.map((s) => `${s.kind}:${s.name}`);
}

test('javascript extracts functions, classes, methods, consts, interfaces, types', () => {
  const src = [
    "import { x } from './dep.js';",
    "export function topLevel() { return x; }",
    'export const handler = (a) => a + 1;',
    'export const FLAG = true;',
    'export interface Shape { area(): number; }',
    'export type Shape2 = { a: string };',
    'export enum Color { Red, Green }',
    '/** Doc for Widget. */',
    'export class Widget extends Base {',
    '  constructor(name) { super(); this.name = name; }',
    '  async render(opts) { return opts; }',
    '  static create() { return new Widget(); }',
    '}',
    "const re = require('./other.js');",
    "export { x } from './reexport.js';",
  ].join('\n');
  const { symbols, imports } = extractJavaScript({ content: src });
  assert.deepEqual(names(symbols), [
    'function:topLevel',
    'function:handler',
    'const:FLAG',
    'interface:Shape',
    'type:Shape2',
    'enum:Color',
    'class:Widget',
    'method:constructor',
    'method:render',
    'method:create',
    'const:re',
  ]);
  const widget = symbols.find((s) => s.name === 'Widget');
  assert.equal(widget.doc, 'Doc for Widget.');
  const render = symbols.find((s) => s.name === 'render');
  assert.equal(render.parent, 'Widget');
  assert.deepEqual(imports.sort(), ['./dep.js', './other.js', './reexport.js']);
});

test('javascript ignores code inside comments and strings', () => {
  const src = [
    '// function fake() {}',
    '/* class Fake {} */',
    'const s = "function inString() {}";',
    'function real() {}',
  ].join('\n');
  const { symbols } = extractJavaScript({ content: src });
  assert.deepEqual(names(symbols), ['const:s', 'function:real']);
});

test('javascript multi-line template literals do not corrupt depth', () => {
  const src = ['const t = `line1', 'class NotAClass {', 'line3`;', 'class Real {', '  real() {', '  }', '}'].join('\n');
  const { symbols } = extractJavaScript({ content: src });
  assert.deepEqual(names(symbols), ['const:t', 'class:Real', 'method:real']);
});

test('python extracts def/class with decorators, docs, and parents', () => {
  const src = [
    '"""Module docstring."""',
    'from .helper import normalize',
    '',
    'class Tool:',
    '    """Tool docs."""',
    '',
    '    @staticmethod',
    '    def clean(raw):',
    '        """Clean a raw token."""',
    '        return normalize(raw)',
    '',
    'def test_something():',
    '    pass',
  ].join('\n');
  const { symbols, imports } = extractPython({ content: src });
  assert.deepEqual(names(symbols), ['class:Tool', 'method:clean', 'test:test_something']);
  const clean = symbols.find((s) => s.name === 'clean');
  assert.equal(clean.parent, 'Tool');
  assert.deepEqual(clean.decorators, ['staticmethod']);
  assert.equal(clean.doc, 'Clean a raw token.');
  const tool = symbols.find((s) => s.name === 'Tool');
  assert.equal(tool.doc, 'Tool docs.');
  assert.deepEqual(imports, ['.helper']);
});

test('python does not extract defs inside docstrings', () => {
  const src = ['"""', 'def fake():', '    pass', '"""', '', 'def real():', '    pass'].join('\n');
  const { symbols } = extractPython({ content: src });
  assert.deepEqual(names(symbols), ['function:real']);
});

test('go extracts funcs, methods, types, and import blocks', () => {
  const src = [
    'package main',
    '',
    'import (',
    '\t"fmt"',
    '\t"example.com/mod/pkg"',
    ')',
    '',
    '// Server does things.',
    'type Server struct { Name string }',
    '',
    'type Handler interface { Handle() }',
    '',
    'type Alias int',
    '',
    'func (s *Server) Start() error { return pkg.Ping() }',
    '',
    'func main() { fmt.Println("hi") }',
  ].join('\n');
  const { symbols, imports } = extractGo({ content: src });
  assert.deepEqual(names(symbols), [
    'struct:Server',
    'interface:Handler',
    'type:Alias',
    'method:Start',
    'function:main',
  ]);
  const server = symbols.find((s) => s.name === 'Server');
  assert.equal(server.doc, 'Server does things.');
  const start = symbols.find((s) => s.name === 'Start');
  assert.equal(start.parent, 'Server');
  assert.deepEqual(imports, ['fmt', 'example.com/mod/pkg']);
});

test('rust extracts fns, structs, impl methods, and use imports', () => {
  const src = [
    'mod engine;',
    '',
    'use crate::core::engine;',
    'use std::collections::HashMap;',
    '',
    '/// Engine configuration.',
    'pub struct EngineConfig { pub iterations: u32 }',
    '',
    'pub trait Runner { fn run(&self) -> u32; }',
    '',
    'impl EngineConfig {',
    '    pub fn run_engine(&self) -> u32 { self.iterations }',
    '}',
    '',
    'fn main() {',
    '    let c = EngineConfig { iterations: 3 };',
    '}',
  ].join('\n');
  const { symbols, imports } = extractRust({ content: src });
  assert.deepEqual(names(symbols), [
    'struct:EngineConfig',
    'trait:Runner',
    'method:run_engine',
    'function:main',
  ]);
  const cfg = symbols.find((s) => s.name === 'EngineConfig');
  assert.equal(cfg.doc, 'Engine configuration.');
  const runEngine = symbols.find((s) => s.name === 'run_engine');
  assert.equal(runEngine.parent, 'EngineConfig');
  assert.deepEqual(imports, ['engine', 'crate::core::engine', 'std::collections::HashMap']);
});

test('rust lifetimes do not break method detection', () => {
  const src = ['impl Cache {', "    pub fn get<'a>(&self, key: &'a str) -> &'a str { key }", '}'].join('\n');
  const { symbols } = extractRust({ content: src });
  assert.deepEqual(names(symbols), ['method:get']);
});

test('garbage input never throws', () => {
  for (const [extractor, content] of [
    [extractJavaScript, 'function { class ( ]]] }}} {{{ const'],
    [extractPython, 'def ((( class:  @@@\n   """unterminated'],
    [extractGo, 'func ((( type }}} import "unterminated'],
    [extractRust, 'fn ((( impl }}} use ::::{ unterminated "'],
  ]) {
    assert.doesNotThrow(() => extractor({ content }));
  }
});
