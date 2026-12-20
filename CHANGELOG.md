# Changelog

All notable changes to `ctxc` are documented here. Format: Keep a Changelog; versioning: SemVer.

## [Unreleased]

## [0.2.0] - 2026-12-20

### Added

- `ctxc stats [path] [--out <dir>] [--format human|json]`: summarize the last build from `manifest.json` (ctxc version, git sha/dirty, files per language, symbols, edges, skipped, approximate flag, content hash) without re-scanning the tree. A missing build exits 3 with the `run ctxc build first` hint.
- `ctxc mcp [path] [--out <dir>] [--stdio]`: zero-dependency MCP server over stdio (JSON-RPC 2.0, newline-delimited). Tools `ask`, `symbols`, `artifact` and `check`; resources `ctxc://MAP.md`, `ctxc://conventions.md`, `ctxc://glossary.md` and `ctxc://graph`. Handles `initialize` version negotiation, notifications, protocol errors and JSON-RPC batches.
- `ctxc clean [path] [--out <dir>]`: the positional path is now honored like every other command (it used to be silently ignored, cleaning the cwd instead).

### Fixed

- `ctxc ask --scope` treated the glob as a regex fragment: `?` became a quantifier instead of "one character", `[...]` classes were accidental, and `**/` did not match zero directories. `--scope` now translates the glob properly (`*` stays in one segment, `**` crosses segments, `?` is one non-separator character) and matches at path boundaries, so `--scope lib` no longer hits `mylib/`.

### Changed

- `ctxc check` now also verifies the generated artifacts against `manifest.contentHash`: hand-edited, corrupted, half-committed or missing `.ctx/` files fail CI even when the source tree is unchanged. Manifests without a content hash keep the previous source-tree-only behavior.

## [0.1.0] - 2026-12-04

### Added

- Initial public release: ctxc — the context compiler: one command turns any repo into a compact, agent-ready map (.ctx/).
- 31 tests covering the CLI, core logic, invalid input and cross-platform paths.
- CI matrix (Node 20/22/24), CONTRIBUTING.md, SECURITY.md with a direct security contact.
- Zero runtime dependencies; Node >= 20; Apache-2.0 licensed.
