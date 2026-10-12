# RAG S7 (FINAL) — The prose layer states the delivered truth: AGENTS.md + docs truth-pass, series Done, one diagnosis gate

- Status: Done (this delivery commit — rag-s7; hash known at the commit itself)
- Series: RAG & agent finishing (slices 1–7; this card covers slice 7 only)
- Depends on: S1 3c38eac · S2 9763389 · S3 bb920b9 · S4 0dfe785 · S5 03dc153 · S6 37be9a8 — all committed.

## Outcome

Every prose surface that agents and operators read says what the system **is now** after S1–S6: the
RAG additions (docx/replace/deleteDocuments, conf `embeddings:`+`reports:`, `db:docs:import`,
`search_company_context`, skills seam, redactor + `write_report`), the tracked metric layer
(73f6306), the green gates, and the real test counts. The six RAG cards AND the four agent-runtime cards (currently `Ready`/`Shaping`) read `Done (commit)`; `rag-s7` flips at its own delivery commit.
The one reported behavior item (S6's escaped KPI subagent error in one-shot mode) is **diagnosed to a
verdict** with a pre-decided disposition; expected outcome is a non-issue at the REPL seam.

**Non-goal:** no error-taxonomy design work, no ADR, no rewrite of historical story cards beyond
the one already-amended card, no doc restructuring or reformatting (biome is absent — hand-style).

## Classification — LOCAL (argued)

No responsibility, seam, or interface changes: this is a prose truth-pass plus at most one small
bounded code touch that the diagnosis gate must pre-justify. The C-item's own code reading shows the
REPL already implements the alleged missing behavior (catch + message-only formatting + tests), so
the likely verdict is a non-issue, not a reclassification. **No Module Map** — nothing structural to
own.

## Scenarios

- Given a fresh clone reads `AGENTS.md` / `docs/CONTEXT.md` / `PROJECT.md`, when it follows any claim there, then every claim matches the 2026-10 tree (7 tools, tracked layer, green gates, RAG gotchas).
- Given all ten committed series cards are accounted for, when a reader opens any of them, then Status reads `Done (commit)` where a delivery commit exists and no card contradicts a later one.
- Given a KPI subagent tool error is produced in a live S6-style run, when the operator replays `--ask`, then the observed failure is classified against the REPL's pinned contract with a recorded verdict (or fixed by the scoped minimal, contract-preserving change).

## Inventory — the checklist (verify each while editing; prune what you find false)

### A. Root `AGENTS.md` (the load-bearing manual; SURGICAL edits, keep the terse voice)

- [ ] **Tracked layer (item A-1).** The structure/KPI-config prose still claims `conf.yaml` gitignored, `kpis/`+`generated.log` untracked, "author conf.yaml before first boot". Truth since 73f6306: `conf.yaml`, `generated.log`, `kpis/*.yaml` (27), `domains/*.yaml` (6) are **all tracked** (verified in `git ls-files`: 35 files, 6 domains / 27 KPIs / conf / log); **only `config/kpis/layer.bak` and `reports/` are ignored** (apps/server/.gitignore:36-45). New guidance: a fresh clone boots as-is; the guard stays for a missing/corrupted conf. Line ~57 "A fresh clone must author this file before the first boot" is the stale sentence.
- [ ] **check-types (A-2).** `AGENTS.md:22` claims the TS7016 early failure and "server:check-types is never reached". Truth: root `bun run check-types` is **4/4 GREEN** since S1. Rewrite the bullet as the fact (kpi-generator's allowlist story is gone).
- [ ] **Tool surface (A-3).** `AGENTS.md:7` and `AGENTS.md:104-110` say "six read-only reference-native KPI tools". Truth now: **6 KPI tools + `search_company_context` (7 on every domain subagent, keyed `toolByName` checked against `DOMAIN_TOOL_NAMES`) + `write_report` (redactor subagent ONLY)**; the guarded `nativeSql` seam is unchanged; the "no 7-format formatter by decision" sentence stays.
- [ ] **Missing sections (A-4).** Add, fact-dense, nowhere else stated in the manual: the **skills seam** (`src/agents/skills/{analysis,reporting}` tracked tree; `FilesystemBackend` `virtualMode` + deny-write — write-deny also denies delete; `/analysis/` on domain subagents, `/reporting/` on the redactor, orchestrator gets none); the **redactor subagent + `write_report`** (first agent-reachable disk write, into `conf.reports.path` or the resolved default); **`db:docs:import`**; conf sections **`embeddings:{provider,model}`** and **`reports:{path}`**; **`buildEmbeddingFunction`** (the one app-side EF builder; ollama transport); the **`readConf`** export (module-level reader — `getConf()` delegates to it); the **company-context collection** (`src/company-context.ts`, `COMPANY_CONTEXT_COLLECTION`, import target input first-arg/`DOCS_IMPORT_PATH`).
- [ ] **Test counts (A-5).** `AGENTS.md:17,27-29` numbers stale. Recount at delivery and write the standing one (parent's current: server **19 files / 216 cases**; config **70**; data-integration **183 unit** + the chroma integration file). Two facts to fix in the same bullet: `test:integration` no longer prints "no integration tests present" (the file exists and runs the real-Chroma contract pass; `bun test` sweeps it and the file probes+bails_SKIP when Chroma is down); `packages/config` fixtures count changed from 64 → 70.
- [ ] **Commands (A-6).** Add `bun run db:docs:import [company_context_dir]` next to `db:ops:import` (script default `../../data_example/company-context/`; input FIRST ARG → `DOCS_IMPORT_PATH` → `resolvePaths().docs`; and the same **stop-the-server-first** DuckDB-writer note as the ops import).
- [ ] **Env gotchas (A-7).** Keep the chroma-heartbeat fact (verify in stretch); add the RAG gotchas: no conf `embeddings:` → chroma's default EF downloads ~86 MB ONNX MiniLM on **first use**; conf WITH `embeddings:` → **ollama needed at query time too** (and `embeddinggemma-2` pulled, per conf.example's operator step); `OPENCODE_API_KEY` lazy-in-boot claim re-verify (still true) + `chat-model.ts` eager read now covers **THREE roles** (orchestrator/subagents/reportWriter — main.ts header states it).

### B. Other prose truth (each: verify line, fix to NOW)

- [ ] `apps/server/src/boot.ts:32-33` — "conf.yaml is gitignored, so a fresh clone must always author it" → tracked since 73f6306; keeper: the guard is the charge for a missing/corrupt file, not a fresh-clone chore.
- [ ] `apps/server/config.example/conf.example.yaml:6-7` — "the root's own conf.yaml is gitignored (operator content)" → now shipped tracked; the example remains the copy-me source of truth for NEW installs; reword to that.
- [ ] `apps/server/.gitignore:36-41` — comment block describes a negation chain that no longer exists (the `config/**` nesting rationale); now the file just ignores `config/kpis/layer.bak` + `reports/`. Shrink the comment to what the two entries do.
- [ ] `apps/server/src/agents/chat-model.ts:5` header comment — "the orchestrator (S3) and the tool surface (S2) call these two functions when they arrive" → they arrived; three roles build at startup (S6).
- [ ] `docs/CONTEXT.md:60` — "Not here: … any KPI-execution tool surface (deleted; to be rebuilt)" → FALSE; the surface lives in `apps/server/src/agents/tools/`. Fix the bullet.
- [ ] `docs/CONTEXT.md:61` — ConfigLoader verbs list ends at `getConf`; add the **`readConf`** export (and, if the line must name shape: conf now carries optional `embeddings:`/`reports:` sections). Verify the line's current wording first.
- [ ] `docs/CONTEXT.md:63` — document pipeline "PDF/TXT/MD → Chroma" → **+DOCX**.
- [ ] `docs/CONTEXT.md:13-15` Report definition — definition stays (still the design truth), ADD a short pointer: the classes are REQUEST-driven via the **redactor subagent** with class procedures in the tracked `skills/reporting/*`, `.md` files via `write_report`.
- [ ] `docs/CONTEXT.md` Reference (:17-19, DocumentReference) — still true: leave.
- [ ] `docs/CONTEXT.md:56` "HTTP routes are not wired yet" — still true: leave.
- [ ] `docs/PROJECT.md:15` "The layer is … untracked — nothing in it is committed… first boot is a paid generation run" → TRUE only pre-73f6306; now the whole layer ships tracked and the first boot **serves** (regeneration only via the two force flags). Fix.
- [ ] `docs/PROJECT.md:31-32` "orchestration designed, pending. KPI query tooling is absent" → the surface is built (S2–S6); fix to present tense.
- [ ] `docs/PROJECT.md:47` "The LLM is contacted only at generation time, never at query time" → FALSE since S4 (every `ask()` is orchestrator + per-delegation subagent calls). Fix the constraint sentence.
- [ ] `docs/PROJECT.md:52` "Not yet buildable: the tool surface…" → stale stamp on a goal criterion; make the criterion plain ("the agent does") or drop the stamp.
- [ ] `docs/PROJECT.md:53` three report classes — now **partially delivered**: redactor + `write_report` + reporting skills exist; the classes are request-driven, endpoints not asserted. One status sentence, not a rewrite.
- [ ] `docs/PROJECT.md:57-65` "Current status" — the whole narrative (deleted tool surface, "nothing serves one", kpi-generation-package Next-delivery pointer) predates the rebuild. Replace with a compact delivered-state paragraph. §63 SPLITS: the **weak-bar caveat stays** (the `rowCount > 0` COUNT(*) probe cannot detect a wrong-subset filter; generated ≠ verified — still true, load-bearing); the **"executed once in its life, and by the generator, not by a server" clause is FALSE since S2 and gets reworded to present tense** — a KPI's SQL now executes at generation time (the probe) AND at query time (every `get_kpi` call through `bindNamedParameters`).
- [ ] `docs/PROJECT.md:67-74` Current priorities — "Rebuild the KPI tool surface" is delivered (`docs/stories/agent-runtime-s2-kpi-tool-surface.md`, commit 8cbb589); deepagent orchestration/subagent registration ("Milestone 7") delivered (`docs/stories/agent-runtime-s3-orchestrator-and-subagents.md`, commit 1d32acf); biome migration + `@/*` deletion are the surviving housekeeping items. Prune/upward-date each bullet against the tree — no slotted series numbering, verify per bullet.
- [ ] `packages/data-integration/README.md:10` — "ingest PDF/TXT/MD" → **+DOCX**.
- [ ] `packages/data-integration/README.md:65-67` quickstart — verify `search` semantics: an unknown collection now REJECTS (`OperationError("Unknown collection …")`, vector-engine.ts:169-177); add one comment line + `replaceSource` mention (`{ replaceSource: true }` re-ingests by source path); `deleteDocuments` stays port-only (NOT facade — state nothing about it here).
- [ ] `packages/data-integration/README.md:83-86` env list — `INGESTION_*` are wired (verified: config/index.ts:50-53); confirm the README text matches; nothing else stale.
- [ ] `packages/data-integration/README.md:91-96` Testing — bare `bun test` now INCLUDES the chroma integration file (probes the heartbeat, `describe.skip` bails when down); say it.
- [ ] `packages/data-integration/ARCHITECTURE.md:16` — tree note `pdf/txt/md` → **pdf/txt/md/docx**.
- [ ] `packages/data-integration/ARCHITECTURE.md:26-28` facade list — add **`search`** (verified public on the facade, facade.ts:636; deleteDocuments/replaceSource are port/option, not facade methods — leave them out).
- [ ] `packages/data-integration/ARCHITECTURE.md:77` port table — `VectorStore` row: Chroma now carries **`deleteDocuments`** (delete-by-where, used by `replaceSource`) alongside upsert/embedding-function.
- [ ] `packages/data-integration/EXAMPLES.md §6 (95-103)` — verify vs new semantics: add the unknown-collection rejection + a one-line `replaceSource` example. Keep the section's shape.
- [ ] **RAG cards s1–s6**: set `Status: Done (<hash>)` with the six commits above (all currently `Ready`). Their bodies stay of-their-era — do NOT prose-fix history.
- [ ] **agent-runtime cards s1–s4**: set `Status: Done (<hash>)` — all four currently read `Shaping`; commits verified: ar-s1 `d46639d` (two-rung boot ladder + required conf llm section; the card-writing commit 4bb48d2 is NOT s1's delivery commit), ar-s2 `8cbb589`, ar-s3 `1d32acf`, ar-s4 `308ec8c`. Status lines only — no prose rewrites of these cards.
- [ ] **rag-s7 (this card)**: flip `Shaping → Done` at its own commit, referencing the commit hash known at commit time (the card cannot carry its own hash beforehand; the flip happens in the delivery commit itself, hash resolved by the flip's placement).
- [ ] **docs/stories/agent-runtime-s3-orchestrator-and-subagents.md:181-202** — the illustrative `domain-subagents.ts` snippet still shows the old positional six-array with the false "compile-checked six" comment. **Decision: UPDATE the snippet** to the keyed `toolByName` shape — this card was already touched by the S4 amendment (Outcome/AC1), so it is not a purely historical artifact; the snippet is its LAST contradiction. Mark the change in the snippet's header line (e.g. "(illustrative; since S4)").
- [ ] **S4 cosmetic:** `packages/data-integration/src/v2/__tests__/documents-vector.test.ts:522-525` — comments/expect indentation one tab shallow; reindent only. No assertion changes (the barrel surface test stays untouched entirely).
- [ ] **S6 cosmetic:** `apps/server/src/agents/tools/__tests__/report-tools.test.ts` — :131 jammed `freshDir();		for` line; :134 `///` typo comment (not :133). Whitespace/comment only. The over-124-char lines at :148 (127) and :153 (126) are **pre-existing prose-length lines, deliberately out of scope** — wrapping them now would churn a green test file for zero truth.

### C. The one possible code item — DIAGNOSE FIRST (gate for ANY code change)

**What code reading establishes today (S7 shaping, verified against the tree):**

- [ ] `repl.ts` already implements everything the report implies is missing: the one-shot branch **has a try/catch** (repl.ts:58-65) that writes `error.message` — **no stack** — to stderr and returns 1; the interactive `ask`, `/domains`, and `/kpis` paths each catch the same way (repl.ts:78-80, 89-91, 94-100). `repl.test.ts:210-222` ALREADY PINS the hypothesized new test verbatim: fake runtime throwing `ToolSurfaceError` in one-shot → stdout `[]`, stderr exactly the message, exit 1. So "add the catch/test" is moot — the REPL seam is contract-complete.
- [ ] **Verdict rule (decide live, record in the card):** run the S6-style failure with infra up: `bun run start -- --ask "<question that delegates to a domain subagent and makes get_kpi throw a parameter error>"`.
  - Observed = clean one-line message on stderr, exit 1 → **non-issue**: the contract behaved as pinned; the "crash" was the sanctioned exit 1. Nothing changes; say so in this card and ship.
  - Observed = a raw multi-line stack on stderr → the error **bypassed** `ask()`'s rejection (an uncaught escape through the deepagents/langchain tool path — TSMException surface, not the REPL); the defect is UPSTREAM and **out of this card's bounded scope**: record the finding (where it escaped, from the stack's top frames) as the delivery note + the next-series seed; only an in-repl.ts formatting-grade change is in scope, and only if the stack provably routes through the catch.
  - Observed = message-shaped but unrepairable (non-Error dump) → the SCOPED minimal fix is inside the existing catch (`errorMessage` handling only), + one pinning test on the exact shape.
- [ ] Optional cosmetic, allowed without the gate: `repl.ts:26` imports `ToolSurfaceError` and never uses it (the error mapping is generic since errorMessage) — remove the import. Zero-behavior change.
- [ ] Keep it BOUNDED: no error taxonomy, no ToolMessage-visibility redesign of deepagents behavior, no wrapToolCall work. If the live facts point upstream, they are NAMED, not fixed.

### C verdict (S7 delivery)

**Non-issue at the REPL seam — ship; nothing changes.** The code reading held: `repl.ts`'s one-shot
branch has the try/catch (:58-65 → now :57-64 after the unused-import removal), writes only
`error.message` — never a stack — to stderr, and returns 1, and the interactive `ask`/`/domains`/`/kpis`
paths catch the same way; `repl.test.ts` pins the exact hypothesized behavior (fake runtime throwing
`ToolSurfaceError` in one-shot → stdout `[]`, stderr exactly the message, exit 1). The gate was closed:
the unused `ToolSurfaceError` import at :26 is removed. Live check: a real one-shot delegation
(`--ask` → domain subagent → `get_kpi`) answered on stdout and exited 0, stderr carrying only boot's
own lines — no escape was produced. **Residual / next-series seed (minimal):** an error that bypasses
`ask()`'s rejection would still be an uncaught escape through the upstream deepagents/langchain tool
path, unobserved offline and not reproduced live here (the S6 report's erroring run did not reproduce);
one future `--ask` live repro that forces a `get_kpi` parameter error, capturing the stderr shape, is
the seed. If a raw stack shows, the defect is upstream (named, not fixed at the REPL). A normal
delegation chain can also run long (one repro was cut by a 300 s command timeout mid-chain and
succeeded on a second attempt) — context, not a finding.

## Constraints

- **Voice:** AGENTS.md/CONTEXT.md edits stay terse and fact-dense; surgical line-level edits, no wholesale rewrite. Project docs are English.
- **Zero behavioral code change** except: the C-scoped minimal (only if the live diagnosis demands it, inside repl's existing contract), the two cosmetic test-file touches (indentation/comment/line-length only, assertions untouched), and the optional unused-import removal. The data-integration **barrel surface test stays untouched**.
- **Historical policy:** committed DONE cards stay of-their-era EXCEPT where a later amendment already touched them (basis: the S4 amendment to agent-runtime-s3). `AGENTS.md`, `docs/CONTEXT.md`, `docs/PROJECT.md`, and the data-integration README/ARCHITECTURE/EXAMPLES must be true NOW.
- **Gates are text bans for prose too:** no `import.meta.`-accessor spelling anywhere in production code (G1), never name the global-reset identifier (G4 — stated in full in docs/), and `docs (deprecated)/` is untouched Spanish design truth.
- Style is hand-enforced (biome absent): tabs, width 120, double quotes, semicolons.

## Delivery slices

1. **Prose truth-pass + card statuses** — the full A+B checklist swept in one pass (grep-verified), rag-s1..s6 flipped to `Done (hash)`. Verification: repo-wide stale-claim grep (`six tools|gitignored.*conf|PDF/TXT/MD|TS7016|five answers|loaded nowhere|future slice|to be rebuilt`) returns only deliberate historical leftovers; root `bun run test` + `bun run check-types` both 4/4 (prose edits must not break a file).
2. **C diagnosis + (only if indicated) the scoped fix** — reproduce with infra + keys, apply the verdict rule, record the observed shape. Verification: the recorded live output (message/exit) matches the pinned repl contract test (`bun --filter=server run test` stays green; if code was touched, also `bun test src/agents/__tests__/repl.test.ts`).

## Verification

- Profile: **local-real** — the repo's automated tripwire is `bun run test` (4/4: config 70, data-integration 183 unit + integration file, kpi-generator, server 19 files/216 cases) plus `bun run check-types` 4/4; the C repro is the one manual-observable step (infra up + LLM keys, one command above).
- Evidence: (a) the grep sweep list delivered with resolved/left annotations; (b) `AGENTS.md` carries the recounted suite numbers; (c) the ten delivered cards (rag-s1–s6, agent-runtime-s1–s4) read `Done (<hash>)`; rag-s7 flips at its delivery commit; (d) the C verdict sentence in this card with the observed stderr/exit shape.
- Rationale: prose claims are verified by the repo's only gates; the single live-repro step is justified only because the C item alleges an escape the offline fakes cannot produce (a real deepagents run on a real subagent error).
