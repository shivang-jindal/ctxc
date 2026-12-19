# ctxc — the context compiler

[![ci](https://github.com/shivang-jindal/ctxc/actions/workflows/ci.yml/badge.svg)](https://github.com/shivang-jindal/ctxc/actions/workflows/ci.yml)

> **One command turns any repo into a compact, agent-ready map.**
> `ctxc build` → `.ctx/` — the linker step for AI coding agents.

**Archetype:** CLI + open spec (Rust/Go core, TS bindings) · **Buzz:** 🔥🔥🔥🔥🔥 · **Moat:** standard

---

## Install

Requires Node.js >= 20. Zero dependencies — nothing to install besides this package.

```bash snipci="skip reason=install"
npm install -g @shivang-jindal/ctxc    # or: npx @shivang-jindal/ctxc --help (no install)
ctxc --help
```

## 60-second demo

```bash snipci="skip reason=demo"
node src/cli.js build <repo> --out <repo>/.ctx
```

## The problem

Every coding agent, every day, re-derives the same understanding of the same repo:
what the architecture is, what the conventions are, what the domain words mean.
It burns 30–60k tokens doing it, does it inconsistently, and then hallucinates
your error-handling convention 15 minutes later.

There's no equivalent of a lockfile for *understanding*. Build tools got
`node_modules`, deps got lockfiles, containers got images — context is still
hand-assembled, per session, per vendor.

## The idea

```
$ ctxc build
  ├─ scan      1,842 files · 2.1s
  ├─ index     24,301 symbols · tree-sitter
  └─ .ctx/ written (3.4 MB)
     ├─ MAP.md           architecture + entry points + data flow
     ├─ symbols.db       SQLite FTS + trigram index (offline retrieval)
     ├─ conventions.md   detected: commit style, error handling, test layout
     ├─ glossary.md      domain terms from names, strings, docs
     ├─ recent-intent.md last 90 days of changes, why-shaped
     └─ deps.dot         module graph

$ ctxc ask "where does auth token refresh happen?"
  → src/auth/refresh.ts:42 (0.91) — called from api/client.ts:118
```

`.ctx/` is **deterministic, incremental, and vendor-neutral.** Any agent (Claude
Code, OpenCode, Cursor, a homegrown loop) can load it in <200 ms instead of
re-deriving it. Commit `.ctx/` or gitignore it — `ctxc check` in CI keeps
it fresh.

**The play:** publish the `.ctx/` format as an open spec. Once three tools read
it, you're not a tool — you're the linker.

## Why it wins

- **Standard dynamics.** Lockfiles, source maps, sourcemap-ish formats — nobody
  "wins" those by being best, they win by being first and open.
- **Compiles once, runs everywhere.** One maintainer runs it; every contributor's
  agent benefits. That's a single point of adoption with network effect.
- **Local-first by design.** No cloud, no account, no code leaving the machine.
  The exact opposite pitch of the closed "index your repo" products.
- **Instant, legible output.** `MAP.md` alone is worth the install — humans read
  it too.

## Who wants it

| Who | Job to be done |
|-----|----------------|
| Contributors | "Explain this codebase before I touch it" |
| Maintainers | "Stop every agent re-deriving my conventions badly" |
| Agent builders | "Cheaper, deterministic context loading" |
| Enterprises | "Local-only indexing — legal will approve it" |

## Features

**v0 (weekend):** `ctxc build` → `MAP.md` (entry points, module graph, top-level
dirs) + `symbols.db` (tree-sitter → SQLite FTS). Node/Python/Go/Rust.
**v1:** incremental builds (file hash cache), `ctxc ask` BM25 retrieval,
`conventions.md` detection, `--check` CI mode, GitHub Action, `ctxc mcp`
(context map over MCP for agents).
**v2:** embeddings (optional, on-device), `.ctx` spec v1 + RFC process, editor
plugins, `ctxc sync` for monorepos, badge for README.

## Architecture

```
tree-sitter parsers ─┐
ripgrep-style scan  ─┼─► core (Rust) ─► .ctx/ artifacts
git log + diff      ─┘        │
                              ├─ symbols.db (SQLite: FTS5 + trigram)
                              ├─ MAP.md     (template + heuristics)
                              └─ ctxc ask   (BM25 ▲ optional local embeds)
```

- **Cold build < 5 s** on a 50k-file repo, **warm < 500 ms.** Speed is a feature:
  agents call it in loops.
- Zero network by default. `--opt-in-telemetry` is a single counter.

## Growth loop

1. README badge: `context: ⚡ ctxc` → visible on every adopting repo.
2. "Add `.ctx/` to your repo" PRs — you can open them *yourself* against any
   open-source project. That's your first 100 users and your demo reel.
3. Agent-framework integrations (LangChain/LlamaIndex/AutoGen loaders) →
   downstream users pull it up the stack.
4. HN post titled "I compiled my repo into a 3 MB file my agent loads in 200ms."

## Competitors & wedge

| Existing | Gap you exploit |
|----------|-----------------|
| Repo-parsing features inside Cursor/Copilot | Closed, per-vendor, re-indexed per session |
| `aider`/`gptme` repo maps | Single-tool, not a reusable artifact |
| Sourcegraph / CodeQL | Heavy, server-first, enterprise-priced |

**Wedge:** open format + local-first + sub-second rebuilds + human-readable `MAP.md`.

## 48-hour MVP

1. Day 1 AM: tree-sitter (or `ctags`-style) symbol extraction → SQLite. Ship `ctxc symbols`.
2. Day 1 PM: directory/file heuristic MAP.md generator. Ship `ctxc build`.
3. Day 2 AM: run against 3 famous repos (express, fastapi, ripgrep), screenshot outputs.
4. Day 2 PM: README with the three screenshots + `Show HN` draft. No website needed.

## Monetization (open core)

- Free: local CLI, forever.
- **Team:** hosted `.ctx` refresh service, shared convention profiles, PR bot that
  comments "your change violates a detected convention (`.ctx/conventions.md#errors`)".
- **Enterprise:** air-gapped build, SSO, custom parsers for internal languages.

## Risks

- **Format doesn't get adopted.** Mitigate: the CLI is useful standalone on day 1;
  the spec is a bet, not a dependency.
- **Model context windows keep growing.** Counter: cost and latency still matter,
  and *consistent* context beats *big* context.
- **Per-language parser maintenance.** Start with 4 languages, accept PRs, wrap
  tree-sitter grammars.

## Build & test

Zero runtime dependencies - Node >= 20 only. No `npm install`, no lockfile.

```bash
# run from the ctxc directory
node src/cli.js --help
node src/cli.js build <repo> --out <repo>/.ctx   # MAP.md, symbols.json, conventions.md, glossary.md, manifest.json
node src/cli.js check                            # CI gate: exit 1 when the committed .ctx/ is stale
node src/cli.js ask "how does auth work" --top 5 # local retrieval over symbols.json
node src/cli.js symbols --kind function --format json
node src/cli.js watch <repo>                     # debounced rebuild on change
node --test test/                                # 69 tests
node src/cli.js clean [repo]                     # remove <repo>/.ctx
node src/cli.js mcp <repo>                       # serve .ctx/ over MCP (stdio)
```

## Use from an agent (MCP)

`ctxc mcp [repo]` serves the built `.ctx/` over the Model Context Protocol on
stdio (JSON-RPC, one message per line). Tools: `ask` (ranked retrieval),
`symbols` (direct index query), `artifact` (`MAP.md`, `conventions.md`,
`glossary.md`, `graph`) and `check` (freshness). Resources: `ctxc://MAP.md`,
`ctxc://conventions.md`, `ctxc://glossary.md`, `ctxc://graph`.

```json
{
  "mcpServers": {
    "ctxc": { "command": "ctxc", "args": ["mcp", "/path/to/repo"] }
  }
}
```

Run `ctxc build` first (and after big changes) so the server has fresh
artifacts to serve.

## v0 status

**Shipped, covered by 77 passing tests:**

- **Build**: `.gitignore`/`.ctxignore`-aware walk (node_modules/.git/build dirs
  always skipped), a depth-tracking line scanner for JS/TS/JSX/TSX, Python, Go
  and Rust that handles nesting, template literals and multiline constructs,
  and five artifacts: `MAP.md` (structure, entry points, LOC hotspots),
  `symbols.json` (id, kind, file, line, signature), `conventions.md`
  (test-file patterns, npm scripts), `glossary.md` (top identifiers),
  `manifest.json` (per-file sha256 + config hash)
- **Check**: content-hash staleness for CI - exit 1 when `.ctx/` no longer
  matches the tree, the build config changed, or the generated artifacts were
  edited/lost since the last build (`manifest.contentHash` verification)
- **Clean**: `ctxc clean [path] [--out <dir>]` removes the out dir under the
  requested root (path parity with every other command)
- **Ask/symbols**: retrieval with `--kind`, `--scope`, `--top` and text/json
  output; `--scope` is a real path glob (`*` stays in one segment, `**`
  crosses segments, `?` is one character, bare words match at a path
  boundary); `export` dumps any artifact; `watch` rebuilds on change (debounced)
- **Stats**: `ctxc stats [path] [--out <dir>] [--format human|json]` summarizes
  the last build straight from `manifest.json` (version, git sha, files per
  language, symbols, edges, skipped, approximate flag, content hash) without
  re-scanning the tree; a missing build exits 3 with the same hint as `check`
- **Export graph**: `ctxc export graph [--format json|dot]` renders the built
  `.ctx/` import graph as JSON (`{nodes:[{id,path,loc}],edges:[{from,to}]}`) or
  escaped DOT; missing `.ctx/` exits 3, empty graph is valid output
- **MCP server**: `ctxc mcp [path] [--out <dir>] [--stdio]` speaks JSON-RPC 2.0
  over stdio (newline-delimited, batches supported): `initialize` version
  negotiation, `ping`, `tools/list`/`tools/call` (`ask`, `symbols`, `artifact`,
  `check`) and `resources/list`/`resources/read` (`ctxc://MAP.md`,
  `ctxc://conventions.md`, `ctxc://glossary.md`, `ctxc://graph`); filesystem
  failures come back as tool errors, malformed JSON as `-32700`
- **Tests**: per-language scanner fixtures (string/comment false positives,
  template literals, multiline imports, depth edge cases), MAP/symbols
  determinism across rebuilds, ignore handling, staleness transitions,
  retrieval ranking, CLI exit codes, MCP protocol surface and transport

**Deferred (v1+, documented, not silently dropped):** more languages (Java,
Ruby, PHP, C#), tree-sitter-grade AST parsing, cross-package import
resolution, incremental rebuilds, per-ecosystem `.ctxignore` templates, and
an MCP server exposing `ask` to editors.

## Incremental builds
`ctxc build` keeps a parse cache in `.ctx/parse-cache.json` keyed by file
content hash, so unchanged files are not re-parsed on the next build (or in
`ctxc watch`). The cache can never change the output: a warm build is
identical to a cold build (only the manifest timing field differs), and it is invalidated automatically when ctxc
is upgraded or the cache is corrupt. Use `ctxc build --no-cache` to bypass it,
and `ctxc clean` removes it with the rest of `.ctx/`.
resolution, incremental rebuilds, and per-ecosystem `.ctxignore` templates.
