# Wiki Schema

## Identity
- **Path:** /home/ilya/Projects/fast_chat/.agents/wiki
- **Domain:** Architecture and behaviour of fast_chat — a self-hosted E2EE messenger with a Go backend, React frontend, federation between servers, and bot support.
- **Source types:** code files and package trees (Go packages, React modules, TypeScript/Python SDKs); README and `docs/` (README.md, docs/STATE.md, docs/COMPARISON.md, docs/DEPLOY.ru.md)
- **Created:** 2026-11-30

## Page Frontmatter
Every wiki page must start with:
---
title: <page title>
category: <one of the Index Categories below>
summary: <one-line description — becomes this page's index entry>
tags: [tag1, tag2]
sources: [source-slug1]
created: YYYY-MM-DD
updated: YYYY-MM-DD
---

`category` and `summary` drive index generation (see **Index Generation** below);
`category` must match one of the wiki's Index Categories. `created` is set once when the
page is first written and never changes; `updated` bumps on every edit.

All seven fields are required by `bin/lint-mechanical.py`, and **`sources` must be
non-empty** (`sources: []` is treated as missing). A page that is itself a source
snapshot therefore lists its own slug — e.g. `src-sse-hub` carries `sources: [src-sse-hub]`
— while a synthesis page lists the source pages it draws on. `overview.md` lives outside
`wiki/pages/` and is not linted.

## Cross-References
- **link_style:** markdown
- **link_style_rules:** config/link-style.md
- See `config/link-style.md` for the exact emit and parse rules. Every wiki skill
  reads that file to decide how to write new cross-references and how to scan
  existing ones.

This wiki is browsed on GitHub, in VS Code preview, and as plain markdown in the repo,
so links are emitted as `[[slug](pages/slug.md)]`:

- Body: `see [[mod-backend](pages/mod-backend.md)] for details`
- Footnote: `[^1]: [[svc-e2ee](pages/svc-e2ee.md)] §3 [synthesis] L120-180 — ...`

## Concept Identity

The slug **is** the concept's identity — there is no separate id. A concept is the
page at `wiki/pages/<slug>.md`; everything that links to it uses
`[[slug](pages/slug.md)]`. This only works if the link graph is trustworthy, so two
rules hold everywhere links are written:

1. **Links are verified, never invented.** Before writing any slug link, the slug must
   resolve to an existing `wiki/pages/<slug>.md` **or** to a page being created in the
   same operation. List the existing page set first (`ls wiki/pages/`); never emit a
   link to a slug you have not confirmed. A link that resolves to nothing is a
   hallucinated link — the failure this discipline exists to prevent.

2. **Homonyms get qualified slugs.** When a new concept collides with an existing slug
   for a *different* sense, qualify both with a discriminator rather than overloading
   one page:
   - `e2ee-messaging` / `e2ee-attachments`
   - `flow-login` / `flow-federated-login`

   Pick the narrowest discriminator that disambiguates. `wiki-lint` warns when slugs
   sharing a base token look like an unintended collision.

Consolidating two pages that turn out to be the same concept (merge), or separating one
overloaded page into qualified pages (split), is the job of the `wiki-merge` skill.

## Citations

Cite every non-common-knowledge factual claim. "Common knowledge" = uncontroversial,
undergraduate-level facts in this wiki's domain. Granularity is paragraph or claim,
never per-sentence. If you cannot produce a citation in one of the forms below,
find one, weaken the claim, or drop it.

Format: Markdown footnotes. Two citation kinds, three valid targets.

**Quote citation** (preferred):
```
The hub keeps a per-session index so a closed window drops its bindings.[^1]

[^1]: [[src-sse-hub](pages/src-sse-hub.md)] §BindSession L88-96 — "BindSession registers a session and starts the reap timer"
```

**Synthesis citation** (when no single quote captures the claim):
```
Encryption is end-to-end for every payload except the room metadata the server routes on.[^2]

[^2]: [[src-e2ee](pages/src-e2ee.md)] §Envelope [synthesis] L40-120 — the per-recipient
      envelope and AAD binding together leave only routing metadata in plaintext
```

Line ranges (`L88-96`) are lines in the raw source file. For a quote they mark the
lines the quote is taken from; for a synthesis they mark the block being summarized.

Three rules for every footnote:

1. **The cited target is one of three forms:**
   - A slug reference to a source-type wiki page, written in the wiki's
     `link_style` (preferred for sources you've ingested via `wiki-ingest`)
   - `raw/<file>` or `assets/<file>` — a path to a local file (for drive-by
     citations where a synthesis page isn't worth creating)
   - `<URL>` — a live URL, tweet, or ephemeral source (no local copy required)

   Never cite entity, concept, or analysis pages — those are syntheses, not sources.

2. **A locator is present.** Always a semantic locator: `§<section>`, `p.<n>`,
   `[HH:MM:SS]` for transcripts, URL anchor for web, or `(YYYY-MM-DD)` for dated posts.

   **Plus a line-range when the source is text-addressable.** If the resolved raw
   file is markdown, plaintext, code, or cached HTML, append a line-range token after
   the semantic locator:

   - `L<start>-<end>` — a range, e.g. `L142-145`
   - `L<n>` — a single line, e.g. `L142`
   - `L142-145,L201-203` — disjoint ranges

   The line range refers to lines in the **raw source file** resolved from the target
   (`[[slug]]` → its `**Source:**` raw path; or a direct `raw/<file>`/`assets/<file>`).
   `raw/` is immutable, so these line numbers are stable references.

   A line-range is **required** for text-addressable sources and applies to BOTH
   citation kinds — a `[synthesis]` footnote marks the block it summarizes with `L…`
   just as a quote marks the lines it quotes. **Exempt** (semantic locator only, no
   `L…`): PDFs, transcripts, and live URLs with no local cached copy.

3. **Either a verbatim quote, or the `[synthesis]` tag plus a description** of
   what the cited range supports. No third option.

Code sources are line-addressable: `raw/backend-sse-hub.go` is a snapshot of the file
with stable lines, so cite `L88-96` against that snapshot, never against the moving
`backend/internal/...` path. Re-snapshotting a changed file means a new `raw/` name
(e.g. `backend-sse-hub-2026-12.go`) so old line numbers stay true.

**Drive-by citation examples:**
```
[^3]: raw/backend-sse-hub.go p.1 L88-96 — "BindSession registers a session ..."
[^4]: https://github.com/golang/go/issues/123 (2026-04-15) — "<quote>"
```

## Cross-Model Review

`wiki-audit strong` runs a second-opinion pass with a different-provider model and
stamps the audited page with an optional `review:` frontmatter block:
```
review:
  model: codex          # gemini | claude-sonnet
  provider: openai      # google | anthropic
  date: YYYY-MM-DD
  status: clean         # or: disputed
  findings: 2           # present only when status: disputed
```
- `status: clean` — the reviewer surfaced no disagreement with the normal audit.
- `status: disputed` — the reviewer flagged overreach or a contradiction the normal
  audit missed; `findings:` carries the count. The detail lives in the (local-only)
  audit report.
- `provider: anthropic` (the `claude-sonnet` fallback) means no different-provider CLI
  was available, so the check is same-provider and weaker.

This block is optional and is added only by `wiki-audit strong`. Pages never need it to
be valid.

## Contradiction Check

`wiki-ingest` runs a cheap contradiction check on the pages each ingest touches, before it
commits. It is a **gate, not an annotation**: every page that lands in git is clean.

- **Scope — touched neighbors only.** The check compares the pages an ingest wrote or
  edited against (a) themselves and (b) the pages that ingest already read (the entity /
  concept pages it updated and the neighbor pages from its backlink audit). It does NOT
  re-read the whole wiki — a conflict with a distant, untouched page is left to the
  periodic `wiki-lint` sweep.
- **Blocking vs. soft.** A **blocking** contradiction is a real factual conflict on the same
  entity under the same scope — incompatible dates, counts, names, or mutually-exclusive
  claims. A **soft** tension (differing emphasis, values within plausible version /
  measurement variance, claims that hold under different scope) is not a conflict.
- **The transient blocker flag.** When a blocking contradiction is found, a single line is
  written to the affected page's frontmatter and the ingest stops before committing:
  ```yaml
  contradiction-check: failed — <one-line reason naming the counterpart [[slug]] or "internal">
  ```
  The machine-readable token is the literal `contradiction-check: failed`. It exists ONLY
  while the conflict is unresolved; resolving the conflict **removes the line**. A committed
  page never carries it — there is no `passed` stamp, no severity history, nothing. Absence
  of the flag is the only "clean" state.
- **Soft tensions are surfaced, not recorded** — mentioned in the ingest summary so you can
  act if you wish, but never persisted and never blocking.

This flag is also what the **Pre-commit Gate** below scans staged files for.

## Pre-commit Gate

This is a git wiki; `bin/hooks/pre-commit` (installed by `wiki-init` via
`git config core.hooksPath .agents/wiki/bin/hooks`) runs **two** deterministic gates before
every commit — no LLM:

1. **`bin/check-contradictions.py`** — scans the **staged** content of `wiki/pages/*.md`,
   frontmatter only, and **blocks the commit** if any page still carries a
   `contradiction-check: failed` flag. Backstop to the skill-level hold in `wiki-ingest`
   step 7b; on a healthy wiki it never fires. Resolve the contradiction and remove the
   `contradiction-check:` line, then re-stage.
2. **`bin/lint-mechanical.py --staged`** — scans the staged pages for **structural**
   problems and **blocks the commit** on any: missing required frontmatter, a broken
   `[[link]]`, or a slug collision (a bare slug clashing with a qualified one). Fix the page
   and re-stage.

- **Fresh clone:** `core.hooksPath` is repo-local config and is not cloned — re-run
  `git config core.hooksPath .agents/wiki/bin/hooks` once after cloning.
- **Override** an intentional commit with `git commit --no-verify`.
- **Nested-root adaptation (local patch to the wiki-init templates):** the wiki root is
  `.agents/wiki`, below the git toplevel, so three small deviations from the skill's shipped
  files are in place and must survive any re-copy:
  1. `bin/hooks/pre-commit` derives its root from its own location
     (`$(dirname "$0")/../..`) instead of `git rev-parse --show-toplevel`, and calls
     `python3` because `uv` is not installed on this machine.
  2. `check-contradictions.py` and `lint-mechanical.py` pass `--relative` to
     `git diff --cached` and read staged blobs with `git show :./<path>`, so their
     `wiki/pages/` prefix check works when the wiki is not the git toplevel.
  3. `lint-mechanical.py` exempts maintenance artifacts (`audit-*`, `lint-*`) from the
     knowledge-page rules: a lint report carries no sources and nobody links to it, so
     the non-empty `sources` and the orphan check would flag the report itself on the
     run that produced it. The exemption is `is_maintenance()`; the files still take
     part in the link graph, so `[[lint-<date>]]` links resolve if they are ever added.
  4. Nothing else in `bin/` is modified.

## Operation Log & Commit Convention
Operations: init, ingest, query, update, lint, audit, merge, split

**Git wiki — the git history is the operation log.** After an operation, the skill
suggests a commit message and commits on your confirmation (skills never auto-commit).
Render the human log on demand with `python3 bin/render-log.py`.

This repo already uses **Conventional Commits** (`chore(deps): bump huma to 2.41.0`,
`test(e2e): …`, `ci: …`), so follow that style. Type by operation:

| Operation        | Type                                  |
|------------------|---------------------------------------|
| init             | `chore`                               |
| ingest           | `docs`                                |
| update           | `docs`                                |
| query (saved)    | `docs`                                |
| lint             | `fix` if fixes applied, else `chore`  |
| audit            | `fix` if fixes applied, else `chore`  |
| merge / split    | `refactor`                            |

**Always append a `Wiki-Op:` trailer**, whatever the subject style — it is what
`render-log.py` keys on, decoupling the log from the subject convention. Which pages
changed is read from the commit diff, so no `Pages:` trailer is needed.
```
docs: summarize the SSE hub

Wiki-Op: ingest
```

Repo convention prefixes the scope; for wiki commits use the `wiki` scope:
```
chore(wiki): initialize the fast_chat codebase wiki

Wiki-Op: init
```

## Index Generation
`wiki/index.md` is a generated, gitignored artifact — never hand-edit it. It is rebuilt
from page frontmatter by `bin/generate-index.py`:
- Run `python3 bin/generate-index.py` **before reading the index**, and **after** any
  operation that adds, removes, renames, or re-categorizes a page.
- The generator groups pages by their `category` frontmatter, in the order categories are
  listed under **Index Categories** below; within a category it lists pages newest-first
  by `created`. Each entry is `- [[slug](pages/slug.md)] — summary _(created)_`.
- Pages whose filename matches `audit-*.md` are excluded (gitignored local-only
  artifacts). A page with an unrecognized or missing `category` lands in an
  `Uncategorized` section.

## Index Categories
Modules
APIs
Decisions
Flows

## Slug Prefixes

Codebase pages use a prefix to group related pages in a flat directory:

| Prefix | Example | Use for |
|---|---|---|
| `mod-` | `mod-backend` | Module/service pages (Go packages, React feature areas, SDKs) |
| `api-` | `api-rest-endpoints` | API surface pages (REST, SSE, Bot API, federation protocol) |
| `dec-` | `dec-sqlite-over-postgres` | Decisions, sourced or reconstructed |
| `flow-` | `flow-message-send` | End-to-end flows |

Prefixes count as the base token for collision checks: `mod-backend` and
`mod-backend-config` are a collision candidate, so qualify with a distinct base rather
than overloading (`mod-backend` / `api-backend-admin`).

## Codebase Conventions

- **README boundary:** wiki pages must not duplicate README content. Extract structural
  signals (what a module owns, why a boundary sits there); link to [README.md](../../README.md)
  for operational content (setup, running, configuration, deployment). When ingesting any
  README, also evaluate it for gaps and suggest edits.
- **Code as source:** snapshot the file into `raw/` before citing it, and cite the
  snapshot's line numbers — never a moving path in the working tree.
- **Repo `docs/` is a source, not a wiki page:** `docs/STATE.md` carries the
  current state and the remaining plan; wiki pages synthesize it and link back.
  Session history and review reports used to live here and were retired — the
  `raw/session-state-*.md` snapshots stay as immutable citations.
- **Raw freshness:** every file in `raw/` is a dated snapshot of one source file;
  `config/raw-sources.json` maps snapshot → source path. A snapshot whose source
  was retired (the file no longer exists) is listed in `config/raw-retired.json`
  with the reason: it stays citable, but there is nothing left to compare it with. Run
  `python3 bin/check-raw-freshness.py` after changing code: it compares bytes and
  lists stale/missing/unlisted snapshots. The check is report-only (exit 0; add
  `--strict` for an opt-in CI gate) — it is deliberately NOT part of the pre-commit
  hook, because a stale citation must not block an unrelated commit. When a source
  changes, snapshot it under a new date, update the citing pages and the manifest;
  do not edit a snapshot in place (cited line numbers would shift silently).

## Conventions
- raw/ is immutable — skills never modify it
- operation log: git wikis record each op as a commit (see Operation Log & Commit Convention) and render it with bin/render-log.py; non-git wikis append to log.md (append-only, never rewritten)
- index.md is GENERATED by bin/generate-index.py and is gitignored — never hand-edit it; set page frontmatter (category, summary) and regenerate instead
- All pages live flat in wiki/pages/ — no subdirectories
- overview.md reflects the current synthesis across all sources
- Cross-reference and citation slug-targets follow `config/link-style.md` —
  every skill reads it before writing or scanning links
- contradiction check: ingest gates on blocking contradictions in touched pages via a transient `contradiction-check: failed` flag, removed before commit — committed pages are always clean (see Contradiction Check)
- pre-commit gate: this git wiki runs bin/hooks/pre-commit (via core.hooksPath) → bin/check-contradictions.py, which blocks any commit staging a page that still carries the flag (see Pre-commit Gate); re-run `git config core.hooksPath .agents/wiki/bin/hooks` after a fresh clone
