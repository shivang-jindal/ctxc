# Changelog

All notable changes to `ctxc` are documented here. Format: Keep a Changelog; versioning: SemVer.

## [Unreleased]

### Added

- `ctxc mcp [path] [--out <dir>] [--stdio]`: zero-dependency MCP server over stdio (JSON-RPC 2.0, newline-delimited). Tools `ask`, `symbols`, `artifact` and `check`; resources `ctxc://MAP.md`, `ctxc://conventions.md`, `ctxc://glossary.md` and `ctxc://graph`. Handles `initialize` version negotiation, notifications, protocol errors and JSON-RPC batches.
- `ctxc clean [path] [--out <dir>]`: the positional path is now honored like every other command (it used to be silently ignored, cleaning the cwd instead).

### Changed

- `ctxc check` now also verifies the generated artifacts against `manifest.contentHash`: hand-edited, corrupted, half-committed or missing `.ctx/` files fail CI even when the source tree is unchanged. Manifests without a content hash keep the previous source-tree-only behavior.

## [0.1.0] - 2026-12-04

### Added

- Initial public release: ctxc — the context compiler: one command turns any repo into a compact, agent-ready map (.ctx/).
- 31 tests covering the CLI, core logic, invalid input and cross-platform paths.
- CI matrix (Node 20/22/24), CONTRIBUTING.md, SECURITY.md with a direct security contact.
- Zero runtime dependencies; Node >= 20; Apache-2.0 licensed.
