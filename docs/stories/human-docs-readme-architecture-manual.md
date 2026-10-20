# Human-facing documentation: Spanish README, ARCHITECTURE, and manual/ (deploy runbook)

- Status: Ready
- Classification: **local** (documentation content only; no runtime behavior, scripts, compose, or code changes)

## Outcome

The project has formal, human-facing documentation in Spanish: a root `README.md` that reads as a project manual (not an agent guide), a root `ARCHITECTURE.md` describing the architecture and referencing the ADRs, and a `manual/` sibling folder holding the Docker deploy runbook moved out of the README. The adjacent `apps/server/README.md` and `apps/frontend/README.md` are rewritten against the actual code. Every factual claim is verified against the codebase — stale claims ("no HTTP server", "six read-only KPI tools", REPL-as-default-entry, MemorySaver, Chrome/'fails startup' chroma claim, missing frontend) do not survive. AGENTS.md and `docs/` remain untouched as the agent-facing layer.

Observed by: reading each file top-to-bottom and checking every claim against code (claim×code list below); links resolve; mermaid blocks render.

## Scope

**In:** `README.md` (rewrite, Spanish) · `ARCHITECTURE.md` (new, Spanish) · `manual/DEPLOY.md` (runbook moved from root README, Spanish; three-mount legacy migration section DROPPED — project finished) · `apps/server/README.md` (rewrite, English) · `apps/frontend/README.md` (rewrite, English) · research artifact `docs/research/env-key-set-per-profile.md` is part of the delivery (already exists, untracked, agent-facing; commit as-is).

**Out (follow-ups, listed at the bottom — do NOT fix here):** `.example_env` dead template keys; `config.example/conf.example.yaml` `embeddinggemma-2` trap; AGENTS.md/data-access.ts "fails startup" comment contradiction; LICENSE (none exists — README must not mention licensing).

**Out, permanent constraint:** no runtime code, schema, compose, or script changes; only the five files above (plus committing the untracked research artifact).

## Folder decision (resolved)

`manual/` at repo root (Spanish word register, "operator manual" tone, distinct from `docs/` = agent knowledge; beaten `guia/` — plural content behind a singular name — and `docs-user/` — hybrid naming). Contents: `manual/DEPLOY.md` at minimum; a second page (`manual/OPERACION.md`, day-2 ops) only if DEPLOY's length during development justifies the split.

## Language decision (resolved)

Spanish for README, ARCHITECTURE, manual/. English for apps/server + apps/frontend READMEs (living dev docs). AGENTS.md and docs/ stay English, untouched.

## Verified facts the docs must respect

Evidence with file:line lives in `docs/research/env-key-set-per-profile.md`. Highlights the docs must encode (the codebase wins over AGENTS.md prose where they disagree):

- **Default entry is the API server** (hono, REST + SSE, `AGENTBI_API_TOKEN` bearer) — NOT the REPL. `--cli`/`--ask` are alternates.
- `AGENTBI_API_TOKEN` REQUIRED in server mode; hard-fail naming the key before anything else (main.ts:69-70, serve.ts:64-71). `/api/health` requires NO token (pinned by test). `.example_env` ships it empty → fresh-clone `start` fails until filled.
- `apps/server/.env` symlink is **NOT git-tracked** → the `ln -s ../../.env apps/server/.env` install step is load-bearing; README must spell it out.
- Query-time keys with tracked conf: `GOOGLE_API_KEY` (orchestrator=google) + `OPENCODE_API_KEY` (subagents/reportWriter=zen); both built BEFORE the entry branch → `--cli` also requires them. Generation needs both too.
- Embeddings: tracked conf = ollama transport, model **`embeddinggemma`** (cite the tracked value, never conf.example's `embeddinggemma-2`); no env key; `OLLAMA_BASE_URL` optional override; failure LAZY at first embed, never at boot.
- Chroma: `CHROMA_HOST`/`CHROMA_PORT`/`CHROMA_TLS` only; `CHROMA_DATABASE` is a dead template line (never present it as functional). **Chroma down is NOT boot-fatal on the tracked-layer path: boot succeeds; the FIRST data-tool call fails naming the host:port.** Do not propagate the AGENTS.md "fails startup" claim.
- Postgres: app reads ONLY `DATABASE_URL` (hard-fail naming it — guard is unconditional at main.ts:72-84, so `--cli` fails too; only AGENTBI_API_TOKEN is server-mode-only). `POSTGRES_*` are compose-only (dev compose interpolates `POSTGRES_PORT` for the port mapping; deploy provisions via env_file). Migrations are NOT run by boot → `db:migrate:dev`/`db:migrate:prod` first.
- `CONFIG_ROOT` effectively required (boot hard-fails naming missing conf.yaml; no wrong-path generation). `DUCKDB_PATH`/`OPS_*`/`DOCS_IMPORT_PATH` optional; `PROMPTS_PATH`/`SKILLS_PATH` fall back to tracked trees. Fresh clone without `data/import/` boots fine, imports fail reading files.
- `PORT` default 3000; invalid → throw naming PORT.
- Dead/unused template keys (must NOT be listed as required): `OLLAMA_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DATABASE_PROVIDER`, `LANGSMITH_*`, `CHROMA_DATABASE`.
- Deploy profile: `POSTGRES_DB/USER/PASSWORD` required, `DATABASE_URL` host = `postgres` (not localhost), path keys needed in-container, compose sets `CHROMA_HOST`/`OLLAMA_BASE_URL` itself.
- Tool surface: 11 read-only tools per domain subagent + `write_report` redactor-only. Boot = two-rung ladder over a git-TRACKED layer (fresh clone skips generation). Two must-keep runbook notes: postgres-outage `503 {"status":"degraded"}` + restart-app recovery; the Prisma baseline (`migrate resolve --applied`) section.

## Scenarios

- Given a fresh clone, when a non-agent reader opens README.md (Spanish), then it states what the project is, architecture-at-a-glance with ONE compact mermaid flowchart (§Arquitectura de un vistazo), requirements, a load-bearing-symlink install, a per-profile env table (DATABASE_URL required for ALL entry modes; AGENTBI_API_TOKEN only server mode), usage (server UI/API/CLI), data import, testing, layout (apps/frontend included), known limitations (with the verified chroma-down behavior), and deploy summary linking to manual/DEPLOY.md.
- Given ARCHITECTURE.md, when read, then it describes the system with up to four mermaid diagrams (overview flowchart; ask→orquestador→subagents→tools→SSE sequence; boot two-rung-ladder flowchart; optional deploy topology) whose node names match README's glance diagram, and its "Decisiones clave" section references the 5 ADRs (0001, 0002 superseded, 0003, 0004 superseded, 0005) in one line each without duplicating them.
- Given an operator, when they follow manual/DEPLOY.md, then the full deploy lifecycle works end-to-end: bootstrap, first deploy (incl. baseline), imports (app stopped), regen one-shot (`-T` + `< /dev/null`), postgres-outage degradation + restart recovery.
- Given the two package READMEs, when read, then no stale claim remains (entry point, tool counts, MemorySaver, Spanish ASCII diagram, sv-create boilerplate); the frontend one describes AgentBI's actual SPA (Svelte 5 / Tailwind 4 / adapter-static / Vite 8; routes `/` y `/reports`; dev proxy `/api→:3000` at 5173; dev-only mock via `localStorage agentbi.mock = "1"`; bearer auth via lib/api/http.ts with 401 hook; no PUBLIC_* vars).
- Given the delivery diff, when checked, then no docs/ file is MODIFIED (the story card and the research artifact are the only docs/ additions, both new).

## Constraints

- Files touched: exactly the five listed above (+ committing the research artifact). Nothing else.
- No AGENTS.md/d docs/ edits; no code changes; keep git-tracked-path facts exactly right (`data/config/kpis` tracked; `data/duckdb`/`data/assets`/`data/import` ignored).
- Human docs get concise what/how; deep "why" stays in AGENTS.md/ADRs/package ARCHITECTUREs behind links. No postscript-style rationale ("X exists because…") in Spanish docs.
- The research artifact is agent-facing evidence: no (or at most one) link from Spanish human docs.
- Do not present any dead template key as functional; do not cite `embeddinggemma-2`.

## Delivery slices

1. **`ARCHITECTURE.md`** (Spanish, incl. the research artifact committed unchanged). No inbound links yet; it fixes the diagram node names and the ADR table README will reference. — verification: claim×code pass on its architecture claims; mermaid syntax conservative + review.
2. **Root README rewrite** (Spanish). Links to `manual/DEPLOY.md`/`ARCHITECTURE.md` written knowing both land by slice 3 (same delivery). — verification: claim×code pass (incl. all env facts above); stale-token sweep; link check (targets exist in final delivery).
3. **`manual/` + runbook move** — create `manual/DEPLOY.md` from the removed README deploy section (minus three-mount legacy, minus agent parentheticals), delete the old README deploy section, keep/link the two must-keep notes. — verification: runbook commands byte-match the previously verified ones; README/ARCHITECTURE/manual node-name consistency one-pass check.
4. **Adjacent READMEs** — apps/server + apps/frontend rewrites (independent). — verification: stale-token sweep (`No HTTP server`, `six read-only`, `MemorySaver`, three-mount leftovers, sv-create boilerplate); claim×code on frontend stack and server layout tree (11 tools, injected checkpointer).

Consistency risk managed: README↔ARCHITECTURE↔manual links all target files from other slices — acceptable because the four slices ship together on master; link check runs against the final tree.

## Verification

- Profile: **manual-observable** (docs-only; no source/test seam exercises prose) with a scripted-claim×code procedure replacing automated evidence.
- Evidence, per slice: (1) **claim×code list** — each check greps the named file(s) and the doc line survives only if the code matches: entry point (apps/server/package.json → src/main.ts → src/server/), auth+health (serve.ts:64-71), token fail-first (main.ts:69-70), query-time key throw (src/agents/chat-model.ts), generation flags (src/boot.ts), tracked layer (git ls-files data/config/kpis), tracked conf embeddings (`data/config/conf.yaml`: ollama/embeddinggemma), chroma lazy-fail (src/data-access.ts + first-tool path; do NOT cite AGENTS.md's claim), DATABASE_URL-only read (main.ts:72-84 — the guard is UNCONDITIONAL before the entry branch, so `--cli` also hard-fails without DATABASE_URL; only the AGENTBI_API_TOKEN guard at main.ts:69-70 is server-mode-scoped), compose pins + one mount (docker-compose.deploy.yml), frontend stack (apps/frontend/package.json, vite.config.ts (`svelteKit({ adapter: adapter({ fallback: 'index.html' }) })` at vite.config.ts:18-32 — there is NO svelte.config.js in the repo; SSR disabled pinned at src/routes/+layout.ts:12), src/routes), in-image SPA build + tripwire (Dockerfile, docker/check-immutable-assets.mjs), symlink untracked (git ls-files apps/server/.env → empty). (2) **Mermaid validation**: GitHub renders natively so the gate is GitHub-dialect syntax; check offline availability of `mmdc` (`npx -y @mermaid-js/mermaid-cli` — likely unavailable; if so restrict to `flowchart`/`sequenceDiagram` with plain `-->` edges, eyeball in editor preview, and note final check is the rendered view on push). Never fake mmdc evidence. (3) **Link check**: scripted grep of `](...)` targets across the five files + stat each target before declaring done. Anchors are stripped (`file.md#section` → stat `file.md`); external `http(s)://` URLs skipped — only relative file-level links are in scope today. (4) **Stale-token sweep**: SUPPLEMENT to a mandatory top-to-bottom read of every rewritten file, NOT a completeness claim — the known stale claims wrap across lines, so a line-based grep alone cannot prove absence. Use wrap/case-tolerant short tokens and normalize whitespace where needed. Each pattern tested against the CURRENT tree; today's hits (the exact sites the rewrite must fix), all in `apps/server/README.md`:
  - `no HTTP` → :5 ("There is no HTTP\nserver;" — wraps across lines 5-6; a `No HTTP server` grep would MISS it)
  - `MemorySaver` → :66
  - `7 tools` → :67
  - `six read-only` → :71
  - `19 suites` → :90 (also new ban: NO suite/test COUNT pinning anywhere in the rewritten docs — repo convention forbids it)
  Banned-token list for the sweep additionally: `three-mount`, `embeddinggemma-2`, `CHROMA_DATABASE`, `sv-create`, `No HTTP server`, `No server`, `ngrok`. (5) **Language/duplication check**: Spanish files contain no carry-over parenthetical rationale; `glob LICENSE*` confirms none to mention.
- Rationale: the change's unit of truth is prose-vs-code, so the highest faithful practical seam is the enumerated claim list executed by the developer, with links and mermaid validated mechanically where possible.

## Follow-ups (out of scope, not fixed by this card)

1. `.example_env` dead keys (`CHROMA_DATABASE`, `LANGSMITH_*`, `OLLAMA_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DATABASE_PROVIDER`) — clean the template.
2. `config.example/conf.example.yaml` says `embeddinggemma-2`; tracked conf uses `embeddinggemma` — align the example.
3. AGENTS.md / src/data-access.ts comment claim "Chroma fails startup" contradicts the verified lazy-first-call failure — fix the comment/doc claim (codebase wins; NOT in this docs card).
