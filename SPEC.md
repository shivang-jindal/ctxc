# ctxc — technical specification

> Companion to [`README.md`](./README.md). This is the build document: CLI surface,
> artifact formats, schemas, algorithms, performance budgets, and test strategy.
> Target audience: someone implementing v0–v1 without further design work.

---

## 1. Design invariants

These are non-negotiable and should be enforced in code review:

1. **Determinism.** Same repo state + same config + same ctxc version ⇒
   byte-identical `.ctx/` output. No timestamps in artifacts (they live in
   `manifest.json`, which is excluded from the content hash). This makes
   `.ctx/` diffable in PRs and cacheable everywhere.
2. **Zero network by default.** Any network access requires an explicit
   `--online` flag *and* a config opt-in. The build must work fully air-gapped.
3. **Speed is a feature.** Cold build < 5 s on a 50k-file repo, warm < 500 ms.
   Agents call this in loops; slow = unused.
4. **Human-readable artifacts.** Every binary artifact has a human-readable
   sibling or an `export`. If `.ctx/` is useless to a human, we've failed.
5. **Degrade, never fail.** A language we can't parse still gets indexed at the
   file/regex level. A broken parser on one file skips that file and records it
   in `manifest.skipped`.

## 2. CLI surface

```
ctxc build [path]              build/refresh .ctx/
  --out <dir>                  output dir (default: .ctx)
  --languages <list>           override auto-detection
  --exclude <glob>             repeatable; merged with .ctxignore
  --jobs <n>                   parallel workers (default: num_cpus)
  --profile <name>             config profile from ctxc.toml
  --format human|json          progress output
  --quiet --verbose

ctxc check                     CI mode: exit 1 if .ctx/ is stale vs. git state
ctxc ask <query...>            retrieval over .ctx/
  --top <n>                    default 8
  --format text|json|md
  --scope <glob>               limit search to paths
ctxc watch                     rebuild on change (debounced, incremental)
ctxc symbols [query]           query the symbol index directly
  --kind function|class|type|route|test
ctxc export <artifact>         dump MAP.md / conventions.md / glossary / deps.dot
ctxc mcp [--stdio]             serve .ctx/ over MCP for agents
ctxc clean                     remove .ctx/ and caches
ctxc version
```

Exit codes: `0` success · `1` check-failed/stale · `2` usage error · `3`
partial build (some files skipped; always accompanied by a warning summary).

## 3. Repository config

`ctxc.toml` at repo root (all optional; defaults are sane):

```toml
[ctxc]
version = 1
exclude = ["**/dist/**", "**/__generated__/**", "**/vendor/**", "*.min.js"]
languages = ["typescript", "python"]   # omit = auto
entrypoints = ["src/cli.ts", "src/index.ts"]   # optional override

[ctxc.map]
maxHotspots = 12
churnWindowDays = 90

[ctxc.ask]
retrieval = "bm25"            # bm25 | hybrid (embeddings opt-in)
embeddings = false
```

`.ctxignore` uses gitignore syntax, merged with `.gitignore` (respecting
`!` negations). A `.ctx/` directory is *committed* by default — `ctxc check` in
CI enforces freshness, exactly like a lockfile.

## 4. `.ctx/` layout

```
.ctx/
├─ manifest.json          tool version, ctxc version, git sha, config hash,
│                         file hashes, skipped files, build stats (content-
│                         hash excludes this file)
├─ MAP.md                 human/agent architecture map
├─ symbols.db             SQLite: symbol index + full-text search
├─ conventions.md         detected project conventions
├─ glossary.md            domain terminology
├─ recent-intent.md       last-N-days change narrative
├─ deps.dot               module dependency graph (Graphviz)
└─ stats.json             machine-readable build stats + metrics
```

### 4.1 `manifest.json`

```jsonc
{
  "ctxcVersion": "1.4.0",
  "specVersion": 1,
  "git": { "sha": "9c1f2ab", "dirty": false },
  "configHash": "sha256:ab12…",
  "files": { "src/index.ts": "sha256:cd34…", "…": "…" },
  "skipped": [{ "path": "gen/schema.py", "reason": "parser-error" }],
  "stats": { "files": 1842, "symbols": 24301, "ms": 2140 }
}
```

### 4.2 `symbols.db` schema

```sql
CREATE TABLE files (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  language TEXT NOT NULL,
  hash TEXT NOT NULL,
  loc INTEGER NOT NULL
);

CREATE TABLE symbols (
  id INTEGER PRIMARY KEY,
  file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,              -- as written
  qualified TEXT NOT NULL,         -- dotted path: acme.http.Client.send
  kind TEXT NOT NULL,              -- function|method|class|struct|type|const|
                                   -- route|test|module|interface|enum|field
  span_start INTEGER NOT NULL,     -- byte offset
  span_end INTEGER NOT NULL,
  line INTEGER NOT NULL,
  signature TEXT,                  -- normalized signature when available
  doc TEXT,                        -- extracted docstring/comment, truncated 512
  parent_id INTEGER REFERENCES symbols(id),
  exported INTEGER NOT NULL DEFAULT 0,
  churn INTEGER NOT NULL DEFAULT 0 -- commits touching span in window
);
CREATE INDEX idx_symbols_name ON symbols(name);
CREATE INDEX idx_symbols_kind ON symbols(kind);
CREATE INDEX idx_symbols_qual ON symbols(qualified);

CREATE TABLE edges (
  from_id INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  to_id   INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,           -- calls|imports|inherits|implements|uses_type
  weight  REAL NOT NULL DEFAULT 1.0,
  PRIMARY KEY (from_id, to_id, kind)
);

CREATE VIRTUAL TABLE search USING fts5(
  name, qualified, signature, doc,
  content='', tokenize='trigram'
);
```

`content=''` (contentless FTS5) + a `sync` routine on build keeps the index
small; retrieval returns symbol ids we join back into `symbols`.

## 5. Algorithms

### 5.1 Build pipeline

```
1. discover     rg-style walker honoring .gitignore/.ctxignore + ctxc exclude
2. classify     language via extension + shebang; bin files marked
3. parse        parallel worker pool, tree-sitter per language
                → (symbols, edges) per file
4. enrich       churn: git log --numstat over window, mapped to spans
                routes: framework-specific extractors (express/fastapi/gin/…)
5. cluster      module graph → communities (Louvain, deterministic seed)
6. render       MAP.md, conventions.md, glossary.md, recent-intent.md, deps.dot
7. index        bulk-insert SQLite + FTS build
8. manifest     hash everything, write stats
```

Determinism notes: fixed worker scheduling does **not** affect output because
every artifact is assembled from sorted collections (`ORDER BY path, line`).
Louvain uses a fixed seed and sorted adjacency.

### 5.2 MAP.md generation

Hotspot ranking (each signal normalized to 0–1 over the repo, then weighted):

```
score = 0.35·centrality     # PageRank on the import/call graph
      + 0.30·churn          # commits touching the file in window
      + 0.20·degree         # distinct importers
      + 0.15·size           # log-scaled LOC
```

Structure of `MAP.md`:

1. **Overview** — one paragraph assembled from: repo name + description
   (package manifest / pyproject / Cargo.toml), primary language(s), detected
   framework, build/test commands.
2. **Entry points** — manifest `bin`/`main` symbols, HTTP route registrations,
   CLI subcommand trees, scheduled jobs.
3. **Architecture** — top communities from the module graph, each with its
   top-3 hotspot files and a one-line role description derived from the
   community's dominant docstrings + path names.
4. **Data flow** — longest paths in the call graph from entry points to
   persistence/network boundaries (detected via known client/DB symbols).
5. **Where to change X** — top 12 hotspots, each: path, role guess, symbol
   signatures, churn.
6. **Test topology** — how tests are laid out, naming pattern, runner command,
   coverage config.

### 5.3 conventions.md detection

| Convention | Detection |
|------------|-----------|
| Commit style | ≥60% of last 200 non-merge subjects match Conventional Commits ⇒ documented |
| Branch naming | regex clustering of last 100 branches (`feat/`, `fix/`, `chore-`) |
| Error handling | per-language patterns: `Result`/`try`/`raise`/error-return ratios |
| Test layout | test dir discovery, naming (`*.test.ts` vs `test_*.py`), runner |
| Naming | camelCase vs snake_case vs PascalCase dominance per symbol kind |
| Imports | absolute vs relative, grouping order, alias usage |
| Lint/format | presence + *effective* config (not just file existence): read `.eslintrc`/`ruff.toml`/`.golangci.yml` and summarize the non-default rules |
| Docs | docstring coverage %, TSDoc/JSDoc style, README sections |
| CI | workflow files → what runs, in what order, typical duration |

Each section includes evidence (`n/200 commits matched`) so the agent can judge
confidence. Absent conventions are listed explicitly under "Not detected" —
that's as informative as the positives.

### 5.4 glossary.md

1. Extract identifier tokens from symbols + string literals + docs (split
   camelCase/snake_case).
2. Score candidate terms: frequency × document frequency inverse (TF-IDF vs a
   generic English/code corpus) × "term-ness" (appears in docs *and* identifiers).
3. Group into terms (multi-word noun phrases from doc sentences containing the
   term).
4. Output: term, definition snippet (first doc sentence containing it),
   occurrence count, 3 example paths.

### 5.5 recent-intent.md

`git log --since=<window> --merges=false --name-only` grouped by community,
summarized as: subsystem → what changed (from commit subjects, deduped) →
linking PR numbers when present (`gh pr list --state merged --search sha` only
when `--online`). Offline mode uses commit subjects alone.

### 5.6 `ctxc ask` retrieval

```
1. tokenize query → terms
2. BM25 over FTS5 (name/qualified weighted 3×, signature 2×, doc 1×)
3. boost: exact qualified match >10×, kind hints ("function X" → kind filter),
   path scope filter
4. optional hybrid: cosine over local embeddings (opt-in, on-device model)
5. expand: one hop along `edges` (callers/callees) for top-3 results
6. return spans with file:line + a one-line context snippet
```

### 5.7 `ctxc mcp` server

`ctxc mcp [path] [--out <dir>] [--stdio]` serves `.ctx/` over the Model Context
Protocol on stdio: newline-delimited JSON-RPC 2.0 on stdin/stdout (stdout is the
protocol channel; anything else must go to stderr). Zero dependencies.

- **Lifecycle**: `initialize` negotiates `protocolVersion` (echoes a supported
  request version, otherwise answers with the newest supported), advertises
  `tools` + `resources`, and reports `serverInfo.name = "ctxc"`.
  `notifications/initialized` and `ping` are handled. Notifications never get
  a response.
- **Tools** (`tools/list`, `tools/call`): `ask` (`query` required; `top`,
  `kind`, `scope` optional), `symbols` (`query`, `kind`, `top`), `artifact`
  (`MAP.md | conventions.md | glossary.md | graph`), `check`.
- **Resources** (`resources/list`, `resources/read`): `ctxc://MAP.md`,
  `ctxc://conventions.md`, `ctxc://glossary.md`, `ctxc://graph`.
- **Errors**: malformed JSON `-32700`, invalid request `-32600`, unknown method
  `-32601`, invalid tool or arguments `-32602`, unknown resource `-32002`.
  A missing `.ctx/` is a *tool* error (`isError: true` with a build hint), not a
  protocol error, so an agent can recover by running `ctxc build`.
- JSON-RPC batches are supported; an empty batch is `-32600`.

## 6. Module layout

```
ctxc/
├─ crates/
│  ├─ ctxc-cli           clap app, config, output formatting
│  ├─ ctxc-core          pipeline orchestration, manifest, hashing
│  ├─ ctxc-parse         tree-sitter adapters (feature-gated per language)
│  │    ├─ typescript/  python/  go/  rust/
│  ├─ ctxc-detect        conventions, entrypoints, frameworks
│  ├─ ctxc-render        markdown artifact renderers
│  ├─ ctxc-index         SQLite/FTS5 store, query engine
│  └─ ctxc-mcp           MCP server (stdio)
├─ bindings/ts           napi wrapper for JS ecosystem (optional v2)
├─ fixtures/             pinned mini-repos for tests + golden outputs
└─ docs/                 spec (this file), format RFCs
```

Language adapters implement one trait:

```rust
trait LanguageAdapter {
    fn detect(&self, path: &Path) -> bool;
    fn parse(&self, src: &str) -> Result<(Vec<Symbol>, Vec<Edge>)>;
    fn entrypoints(&self, repo: &RepoIndex) -> Vec<Entrypoint>;
}
```

Adding a language = one crate + fixtures + a golden test. That's the
contribution story.

## 7. Performance budgets

| Scenario | Budget | Strategy |
|----------|--------|----------|
| Cold build, 50k files | < 5 s | parallel parse, no type-checking, rg-speed walker |
| Warm build (1 file changed) | < 500 ms | per-file hash cache, incremental FTS patch |
| `ctxc ask` | < 100 ms | in-process SQLite, warm connection |
| Memory, 50k files | < 500 MB | streaming inserts, capped docstrings |
| `.ctx/` size | < 1% of repo size | contentless FTS, truncated docs |

Explicit non-goals for v0–v1: type inference, cross-file semantic resolution
beyond import edges, whole-program analysis. Speed beats completeness — the
agents bring their own deep analysis.

## 8. Failure modes & handling

| Failure | Behavior |
|---------|----------|
| Unknown language | regex-level index (symbols via ctags-like heuristics), flagged `approximate: true` in manifest |
| Parser crash on a file | skip + record in `skipped`, continue; exit code 3 if any |
| Generated code bloat | auto-detect (`@generated`, `DO NOT EDIT`, `.min.`) → excluded from MAP but listed |
| Monorepo | detect workspaces; build one `.ctx/` per workspace + a root index pointing at them |
| Huge repo (>200k files) | refuse with `--force` hint; suggest workspace scoping |
| Not a git repo | build works; `churn`/`recent-intent` marked unavailable |
| Dirty working tree | build includes uncommitted state; `manifest.git.dirty=true`; `ctxc check` warns |

## 9. Test strategy

1. **Golden-file fixtures.** `fixtures/` holds 8 pinned mini-repos (one per
   language + a monorepo + an adversarial one with generated code and parsers
   that must be skipped). CI asserts byte-identical artifacts.
2. **Determinism property test.** Build twice in random worker-count order ⇒
   identical content hashes. Runs on every PR.
3. **Incremental equivalence.** Warm build after a synthetic single-file change
   produces output identical to a full rebuild.
4. **Retrieval relevance set.** 50 hand-labeled (query → expected symbol) pairs
   across fixtures; recall@5 must stay ≥ 0.9 in CI.
5. **Perf regression gate.** Benchmark repo (pinned 50k-file snapshot) in CI;
   fail on >20% regression.
6. **Fuzzing.** Parser adapters fuzzed with corrupted sources; must not panic
   (skip + record instead).

## 10. Spec compliance & versioning

- `specVersion` in `manifest.json` semantically versions the *format*.
- Readers (agents/tools) MUST ignore unknown fields; MUST fail loudly on a
  higher `specVersion`.
- Additive changes bump minor; removals/meaning changes bump major and require
  an RFC in `docs/rfc/`.
- `ctxc check --migrate` rewrites older specs in place.

## 11. v1 → v2 cut line

Ship v1 when: 4 languages are stable, golden tests pass, warm build < 500 ms,
`ask` relevance ≥ threshold, the GitHub Action enforces freshness, and
`ctxc mcp` serves the map to agents over stdio.

Defer to v2: embeddings, napi bindings, per-workspace monorepo orchestration,
editor plugins, the `.ctx` RFC process.
