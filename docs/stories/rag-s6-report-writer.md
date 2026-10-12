# S6 — The agent can DELIVER: one `redactor` subagent writes class-procedured reports as `.md` files behind an app-owned `write_report` tool, to an operator-configurable reports directory

- Status: Done (37be9a8)
- Series: RAG & agent finishing (slices 1–7; this card covers slice 6 only)
- Depends on: S5 (committed 03dc153 — the skills seam, the tracked `reporting/*` group, the inherited
  deny-write), S4 (0dfe785 — the seven-tool surface and `parseToolInput` exported), S3 (bb920b9 — the
  seeded `report-writer.md` stub and the conf `llm.reportWriter` role, validated but built by nobody).
  Spec source: `apps/server/README.md:96-100` (the `## Skills` tree's `Subagente redactor` branch).
  User intent (verbatim): "report writer implementation… export output .md content to files in a
  configurable path (conf.yaml maybe) so we can offer (in the future) the content to the frontend,
  which can render md reports."

## Outcome

The runtime gains its **third model role and first writer**: a custom `SubAgent` named `redactor`
(model = the conf-declared `llm.reportWriter` role, the first code to consume it) with skills
`["/reporting/"]` (the three `reporte-*` SKILL.md bodies S5 shipped, now consumed) and **one**
app-owned tool, `write_report`, which writes the report's markdown as a `<class>-<slug>-<timestamp>.md`
file under an operator-configurable reports directory and returns the **absolute path as text** — the
first agent-reachable disk write in this system. The directory defaults to `apps/server/reports`
(a **derived seventh `resolvePaths` answer**) and is overrideable by an optional conf `reports:`
section. `main.ts` builds `models.reportWriter` beside the other two roles — making the reportWriter
role's key read **eager at startup**, documented as an accepted posture change. `orchestrator.md`
gains ONE routing sentence (S4 precedent); the redactor's inherited S5 deny-write stays
(no `permissions` on the spec — the S5-pinned full-replacement hazard) because `write_report` is
app-owned, not an fs write. The oracle: a `bun run start -- --ask "redacta el reporte ejecutivo
de octubre"` ends with the answer naming the written file, and the file exists with the report's
markdown in it.

Non-goals: no scheduling (reports are request-driven, only when the orchestrator delegates); no
HTTP/frontend/read-back — the future frontend reads the directory directly, there is no report
listing tool; no KPI tools or `search_company_context` on the redactor (analyses arrive in the task
description; see Alternatives); no report registry/metadata side-car; no AGENTS.md/docs pass (S7).

## Scenarios

- Given the amended runtime, when the domain subagent specs AND the redactor spec are enumerated,
  then `redactor` carries `name: "redactor"`, skills `["/reporting/"]`, a `tools` array of exactly
  `[write_report]`, NO `permissions` key (inherits the deny-write), and `systemPrompt` containing
  the written identity line and `write_report` with no unresolved `{{`.
- Given a scripted orchestrator that delegates one task to `redactor` and a redactor whose model
  emits a `write_report` call with real markdown content, when `ask()` completes, then a file
  `ejecutivo-<slug>-<UTC>.md` exists inside the injected temp reports dir with the content VERBATIM,
  the tool returned its absolute path, and the `ask()` answer (the orchestrator's final text)
  contains that path — and a `console` spy wrapped around the whole scripted run records ZERO
  `console.log`/`warn`/`error` calls (the write happens through `node:fs`, never a channel).
- Given a cold thread with no prior domain delegations, when the user asks for a delivered report,
  then the scripted orchestrator runs the TWO-STAGE order rule 5 pins — the domain (analysis)
  task FIRST, the `redactor` task SECOND carrying the analyses, then the aggregated reply — never
  a delegation ordering the redactor could not use.
- Given an EMPTY hand-off (the redactor task carries no analysis, or the domain answers
  nothing usable), when the redactor's turn is scripted with the skill's §11 refusal condition,
  then `write_report` is called ZERO times and the redactor's aggregate reply declares the
  limitation — "exactly once" is the WITH-analysis contract, refusal is the WITHOUT-analysis
  contract, and both are pinned.
- Given the `write_report` schema, when any input other than exactly
  `{ title, reportClass, content }` is parsed (extra key, wrong class, empty/whitespace-only
  content, non-string title), then it fails as a `ToolInputParsingError` naming the field —
  `.strict()` like every sibling and the converted-schema sweep (S2's silent-key-drop tripwire)
  passes over the adapted surface including this tool.
- Given a `title` like `../../.env`, `Análisis de Ventas Q4!!!`, or a 200-char string, when the tool
  composes the filename, then the bare title NEVER becomes a path segment: the name is built only
  from `reportClass` + a slug (NFD-diacritic-stripped, lowercased, `[a-z0-9-]` only, ≤64 fallback
  `reporte`) + a UTC timestamp — so traversal is impossible BY CONSTRUCTION and the recorded test
  pins titles containing `../`, path separators and unicode all resolve to one flat file inside the
  reports dir. Defense-in-depth: the composition asserts the resolved file's dirname equals
  `path.resolve(reportsDir)` before writing.
- Given a filename the instant already produced (echo of a same-second write with the same
  everything), when the tool writes again, then it does NOT overwrite — it appends `-2`, `-3`… to
  the slug until the name is free (timestamped names make this reachable only under deliberate
  repetition; the policy is "never clobber", pinned in the tool suite via an injected clock).
- Given a conf with a `reports:` section and one without, when the schema validates
  (packages/config fixtures), then both parse — and `{ path: 42 }` is rejected naming
  `reports.path` — while the OPTIONAL section changes nothing else (the boot missing-conf guard's
  text is untouched; see the argument below).
- Given a fresh default resolver run (no conf override), when a report is written, then it lands at
  `<cwd>/reports/…` by default and the dir is created on demand by the tool (`mkdir recursive`) —
  resolve-paths still **touches nothing**.
- Given any disk failure (reportsDir path occupied by a file, read-only fs), when `write_report`
  fails, then the error is relayed VERBATIM through `mapToolError` — no paraphrase, matching the S4
  relay discipline; a repairable disk error is environment text, not a new `errors.ts` row.

## Constraints

- **The reports location — default owned by the resolver, override composed in main, ONE statement
  of each.** `resolve-paths.ts` gains the SEVENTH `ResolvedPaths` answer, DERIVED like `skills` with
  NO env key: `reports: join(base, "reports")`. Its doc "one function, six answers" becomes seven.
  The optional conf `reports: { path: string }` override is applied in `main.ts`'s composition: an
  absolute `path` replaces the default verbatim; a relative one resolves against the process cwd —
  the SAME taken-verbatim contract every env-taken path keeps (no normalization, no rewriting; a
  mistyped path is visible). The resolver stays conf-blind (`touching nothing` — it reads env, never
  files/dirs), so the override is operator DATA composed at the composition site, the same kind as
  `buildEmbeddingFunction(configLoader.getConf())` beside it. **Literal pins are delivery work, same
  discipline as S5's sixth answer**: `resolve-paths.test.ts`'s BOTH full-object `toEqual` sites
  (:31-38, :97-109) gain `reports: join(BASE, "reports")`; `boot.test.ts`'s `pathsFor()` literal
  (:71-81, used at :271/:719) gains the field — it is a REQUIRED field, so the missing key also
  type-fails there; header counts up by one. Verified by sweep these are the only `ResolvedPaths`
  literals in `apps/server/src`. The resolver's TOUCHES-NOTHING claim gets a directed pin too:
  the existing resolve-paths case (asserting only `root`/`dataFile` absence today, :46) extends
  with `expect(existsSync(paths.reports)).toBe(false)` — a resolver that created `reports/` would
  pass every updated literal and silently break the "no guard: a missing root is a state" policy,
  so the extension rides the same commit.
- **Conf section — OPTIONAL whole key, like `embeddings:`; the guard text does NOT change.**
  `ConfDefinitionSchema` gains `reports: z.object({ path: z.string().min(1) }).optional()`
  (packages/config/src/kpi.schema.ts, beside `embeddings`; test fixture cases: accepted / absent /
  rejected type). Argument that the boot message survives: `boot.ts:374-389` and `roleModel`'s
  null-conf message both name the **required** `llm:` roles only, and an OPTIONAL whole key is
  neither missing nor malformed when absent — the message's truth ("author it with the required
  llm: section") is unchanged; changing a missing-conf message because a new OPTIONAL section
  exists would be wrong in both directions. `conf.example` gains a commented-out, documented
  `reports:` block; `.gitignore` gains `reports/` (generated user deliverables, untracked).
- **The example's `reportWriter` line is RECONCILED, not ported stale.** `conf.example`'s
  `reportWriter:` becomes `provider: zen, model: <zen-model-id>` — matching the other three roles
  and the one key every agent role already needs (OPENCODE_API_KEY) — and its comment is refreshed
  from "Future slice's identity, declared now" to "the report-writer subagent's model, built at
  startup; its key is read the same way as the other roles, eagerly". Reason: with main's new
  eager construction, a fresh clone copying the CURRENT example (google) would need
  GOOGLE_API_KEY at startup for a role the operator may never use — the example would be exactly
  the thing converting the eager-read posture change into every fresh clone's default failure.
- **The OVERRIDE composition is a small PURE TESTED function, not main-local glue (the embeddings
  pattern).** The first draft's "no unit (G2)" claim was FALSE — G2 bans only test→`main.ts`
  imports, and the buildEmbeddingFunction precedent cited IS a standalone tested module. The
  composition is extracted: a standalone `resolveReportsDir(conf, fallback, cwd = process.cwd()) :
  string` module (like `src/embeddings.ts`; NOT inside `main.ts`, NOT inside conf-blind
  `resolve-paths.ts`) with its own unit suite: absent/null conf → `fallback`; an absolute `path`
  verbatim (no normalize, no trim); a relative `path` → `join(cwd, path)`. `main.ts` calls it
  with `result.config.conf` and `paths.reports`.
- **`write_report` — app-owned, fixed root, no path input, never overwrite.** New
  `src/agents/tools/report-tools.ts` exporting `makeReportTools(reportsDir: string,
  opts = {}): { writeReport: KpiTool<string> }` — a `KpiTool` record reusing the surface's machinery
  (S4 precedent: the record SHAPE is the surface contract, not KPI-ness) with `parseToolInput` and
  the verbatim `mapToolError` relay; NO new `errors.ts` row (the empty-layer/conf classes are
  conf-shaped; a disk error is relayed as-is). Input `.strict()`:
  `{ title: trim().min(1).max(120), reportClass: z.enum(["ejecutivo", "anomalias", "bajo-demanda"]),
  content: z.string().min(1).refine(non-whitespace) }`. Filename = `{reportClass}-{slug(title)
  ≤64 or "reporte"}-{YYYYMMDD'T'HHMMSS'Z' UTC}.md`, composed ENTIRELY tool-side (no parameter
  carries a path, so no traversal surface exists — the recorded security tests are therefore pins
  ON the composition, not rejections of a schema string); collision suffix `-2`/`-3` before the
  extension rather than any overwrite; an optional injected `now` (default `new Date()`) pins
  determinism; `mkdirSync(reportsDir, {recursive:true})` before each write; returns the ABSOLUTE
  path (the orchestrator relays it as its answer text). `reportToolsPath`-style assertions in the
  suite check in-dir containment after every join. It is the tool that touches the disk, and the
  REPORTS dir is its only root — it never observes `skills` or the kpis root.
- **The redactor spec — a custom SubAgent, born in the agent layer, EXPORTED.** `domain-subagents.ts`
  is "one SubAgent per domain"; the redactor is not a domain and gets NO `DOMAIN_TOOL_NAMES`
  membership (that registry stays exactly seven). The spec is built by a small builder NEXT TO
  `createAgentRuntime` (agent-runtime-local or one sibling file) and **EXPORTED from its module**
  ("implementer's choice" of shape, never of visibility — the spec pins read it directly). Fields,
  pinned: `name: "redactor"` (the task tool's routing key, per README's `Subagente redactor`), a
  Spanish `description` the task tool's auto-enumeration shows the orchestrator, `systemPrompt:
  reportWriterPrompt()` (the BOUND template — S3's file, authored; see the prompt constraint),
  `tools: [asLangChainTool(writeReport)] as SubAgent["tools"]` (the single adapted record),
  `skills: ["/reporting/"]`, `model: deps.models.reportWriter`, and **NO `permissions` key** — the
  S5-pinned FULL-REPLACEMENT hazard: declaring any array drops the whole inherited deny-write rule
  (and with it the skills tree's read-only guarantee); the redactor's file access is skills-READ
  through the shared backend, its write is the app-owned tool. The orchestrator's group constant
  grows symmetrically: `REDATOR_SKILL_SOURCES = ["/reporting/"]` beside `DOMAIN_SKILL_SOURCES` —
  the runtime owns the group convention, main never names it.
- **The harness seam is DEFAULTED, and the wrong-model hole is closed by an identity PIN — the
  anti-coalescing pin.** The harness (`scripted.ts`'s `agentRtHarness`, built on 12 call sites
  across agent-runtime.test.ts AND skills-wiring.test.ts — a file this card now names) does NOT
  gain required fields: `AgentRtHarnessOptions` handlers gain a `reportWriter` responder DEFAULTED
  to a trivial responder, and the harness options gain a `reportsDir` DEFAULTED to a fresh temp
  dir — so the 12 existing call sites stay untouched GREEN and only the redactor suite passes the
  explicit overrides. The silent failure mode this closes: deepagents does NOT throw on an omitted
  subagent model — `model: agentParams.model ?? defaultModel` (dist langsmith--RbtjNdQ.js:4452 /
  :4464, verified) coalesces, so a forgotten `models.reportWriter` seam would run the redactor on
  the ORCHESTRATOR's scripted model — wrong-model, not a red suite. Two directed pins, therefore:
  (1) the redactor spec's `model` IS the injected `reportWriter` instance (`toBe` on the instance
  captured by the harness — impossible to satisfy by coalescing); (2) the delegated redactor turn
  actually routes through the reportWriter responder in the scripted report scenario.
- **The redactor's tool set is write_report ONLY — minimal-honest, argued.** Its `entradas` are "a
  partir de análisis y evaluaciones ya producidos": the analyses arrive inside the orchestrator's
  task description; the skills carry the per-class procedures ("no escribir" rules, structure,
  distinción observado/causa/recomendación). `search_company_context` (skill §4's RAG grounding)
  and the KPI tools are REJECTED here, each for a stated reason: every extra tool is a surface
  amendment (a converted-schema sweep entry, a delegation-script stage, a suite of pins) with no
  demonstrated live need — the numbers the skills cite MUST already be verified (the skills'
  precondiciones: "análisis verificados y con evidencia"), and re-verifying numbers is the domain
  subagents' job, soaked before delegation. Recorded as a revisit-if-live-shows-hunger: one tool
  later is a one-line registry add IF a real ask shows the redactor fabricating context, not
  speculative capability.
- **Aggregation-free ground truth for the write, with the refusal path CONDITIONAL**: the redactor
  is a composer, not an analyst — its prompt forbids inventing data and requires that with a real
  analysis hand-off `write_report` is called EXACTLY once with the FULL markdown (the file write is
  not streaming), and its reply is the confirmation + the absolute path. "Exactly once" is
  conditional BY DESIGN, reconciled with the shipped skills: `reporte-ejecutivo` SKILL.md §11 says
  "Sin análisis → no generar el reporte; declarar limitación" — so the prompt's reply contract is
  the two-armed one: WITH analyses → one write + the path; WITHOUT (or with only unusable input) →
  NO `write_report` call at all, and the reply declares the limitation in one short Spanish line.
  The two-armed behavior is pinned BOTH in the prompt suite and in the two scripted runtime cases
  (the write-once run and the empty-hand-off refusal run). The path reaches the user ONLY in the
  orchestrator's answer text; the tool performs NO channel I/O of its own — no `console.*` anywhere
  in `report-tools.ts` — and that is pinned at BEHAVIOR level, not by citation: a console spy
  (`jest.spyOn(console, "log"|"warn"|"error")` — the bun-test spelling, spyOn the global console)
  wraps the whole scripted `write_report` run and asserts zero calls. The first draft cited the
  repl purity pins as its evidence, but repl.test.ts runs against a FAKE runtime — real tool
  channel silence is unserved by it; the existing repl pins continue to hold the REPL contract and
  stay green for exactly that narrower reason.
- **Prompts: author the template, bind it, amend THREE pins deliberately.** `report-writer.md`
  becomes the real ~12-line Spanish template. Its placeholders are NOTHING — deliberately: nothing
  is per-construction here (the report's inputs arrive per-task; the class procedures live in the
  `/reporting/` skills, whose names the SkillsMiddleware block already lists for the redactor; a
  domain-style digest would duplicate data). It contains: identity (You take analyses and
  evaluations already produced and write the report the task names — you do not run tools to
  obtain data), the activation rule (read the matching skill via `read_file` and follow it — with
  the DIR MAPPING STATED EXPLICITLY, because it is NOT the class name alone:
  `ejecutivo → /reporting/reporte-ejecutivo/SKILL.md`, `anomalias → /reporting/reporte-anomalias/
  SKILL.md`, `bajo-demanda → /reporting/reporte-bajo-demanda/SKILL.md` — the shipped dirs are
  `reporte-<class>`, so the prompt must spell the mapping or the model guesses a
  `/reporting/ejecutivo/` that does not exist), the two-armed write/reply contract (WITH analyses:
  `write_report` once, full markdown, `title` = a short Spanish heading, then the confirmation +
  the returned absolute path; WITHOUT: no write, declare the limitation — SKILL §11), the honesty
  rule (no invented numbers; uncertainty says so).
  `prompts-binding.ts` gains `reportWriterPrompt(): string` returning the template (a no-placeholder
  binding today; the load/substitution machinery stays the seam if a token ever earns a value).
  Amended pins, exact: (1) `prompts-binding.test.ts:44-50` ("the seeded report-writer file is
  loaded nowhere: it still holds its placeholder") is REPLACED by "the constructed report-writer
  prompt is the authored template, bound and token-free": `reportWriterPrompt()` contains the
  identity line and `write_report`, `toContain("/reporting/reporte-ejecutivo/")` (a REAL shipped
  path — the first draft's pin would have passed on a literal wrong path, since a literal
  `toContain("/reporting/ejecutivo/")` of a nonexistent dir is indistinguishable green), and
  `.not.toContain("{{")`; the :37-42 existence list is UNCHANGED
  (the same four files, report-writer.md now authored); (2) `agent-runtime.test.ts`'s no-unresolved
  token pin extends its `flatMap` to include the redactor's turns (via the DEFAULTED harness seam —
  reportWriter responder + temp reportsDir, see the redactor constraint; no existing call site
  edits); (3) the runtime spec-enumeration prose
  ("the S3 domain subagents") gains the redactor's spec pin as a new test, and the converted-schema
  keyword sweep (:252+) runs over the redactor's ONE adapted tool too (strict shape, no
  Gemini-rejected keywords — `write_report`'s schema is a fresh conversion surface, S2's named
  failure mode).
- **`orchestrator.md` gains ONE routing rule with the ORDERING stated (rule 5, the S4 precedent;
  sentence-shaped, not a procedure)**: when the user asks for a delivered report rather than a
  question answer, first ensure the needed analyses exist — a thread with none obtains them via
  the usual ONE-task-per-domain delegations BEFORE reporting — then delegate ONE `task` to
  `redactor` with the report class, the period/specifics and the relevant domain analyses, then
  relay the `.md` path in the reply. The ordering is load-bearing, not decorative: the redactor is
  an isolated subagent — it gets NO `task` tool (deepagents' task tool enumerates the
  orchestrator's OWN specs; subagent graphs do not delegate), so it cannot fetch analyses itself,
  and rule 5's first draft presupposed an analysis inventory a COLD thread does not have.
  `redactor` delegating is structurally impossible; the orchestrator sourcing first is the only
  live order. The task tool description already enumerates `redactor`; the sentence owns the WHEN
  and the WHAT-to-hand-over, which the name alone cannot carry. The orchestrator's
  `{{ domainTable }}`-only placeholder set is unchanged
  (no new token — the sentence is static text), so the binding function is untouched. Evidence:
  the two-stage scripted pin (domain task → redactor task → aggregate, the Scenario above) —
  alongside the empty-handoff refusal pin.
- **`main.ts` builds the third role, and the eager key read is an ACCEPTED posture change.**
  `models` gains `reportWriter: createChatModel(roleModel(result.config.conf, "reportWriter"))`.
  Effect: a conf naming a provider whose key is missing now fails the startup there, naming the
  key — not at the first report request. Argued: desirable and consistent — `main.ts`'s own doc
  already states "the agent roles read their conf-declared keys eagerly here, AFTER boot", the
  fail-loud placement is chat-model.ts's committed decision ("at construction — never lazily
  inside an invoke"), and laziness is UNBUYABLE without deepagents surgery: the redactor spec's
  model is a construction-time reference, so the instance must exist at startup regardless. The
  role is conf-REQUIRED in the schema already (stale confs fail the boot for the right reason
  before ever reaching this line). This operator's conf (`reportWriter: zen/mimo-v2.5`) reads the
  already-required OPENCODE_API_KEY — no new key burden here, and the docs put the change in the
  file's key-reads paragraph.
- **Gates.** No new `new ConfigLoader`, no `publish` site (G3 untouched); no test imports
  `main.ts` (G2); no `import.meta.` in production src (G1 — the tool takes `reportsDir` as a
  parameter, never resolving it); no global reset (G4). No new dependency.

## Delivery slices

1. **This card IS series slice 6**, in two steps:
   - a. **The write surface** — `report-tools.ts` + `write_report` suite (temp reports dir, real
     fs, injected clock, console spy), the conf `reports:` schema + fixture cases (packages/config),
     the `resolveReportsDir` module + its unit suite, the `conf.example` block AND its reconciled
     `reportWriter` line, `.gitignore`; verification: new `src/agents/tools/__tests__/report-tools.test.ts`
     green offline, `resolveReportsDir` suite green, `bun --filter=config run test` green (three
     fixture cases), root `bun run test` 4/4. Observable without the runtime: the unit tool.
   - b. **The birth** — resolver seventh answer + the enumerated literal updates (resolver test
     INCLUDING the existsSync extension, `pathsFor`, doc counts), `models.reportWriter` in main,
     runtime deps (`models.reportWriter`, `reportsDir`), the EXPORTED redactor spec +
     `["/reporting/"]` constant, the DEFAULTED harness seams (reportWriter responder + reportsDir —
     `scripted.ts`), `reportWriterPrompt()` + authored template, `orchestrator.md` rule 5 (with
     ordering), the amended pins; verification: runtime suite (spec pins incl. the
     reportWriter-instance `toBe` pin + the scripted two-stage report + the empty-handoff refusal +
     the console spy) green, the 12 pre-existing harness call sites untouched-green (agent-runtime
     AND skills-wiring), repl suite untouched-green, `bun --filter=server run check-types` run
     EXPLICITLY (the root early-abort masks it — and skills-wiring's new type surface lives here),
     root `bun run test` 4/4, gates green.
   - Observation for b: the live `--ask` report is operator-run opt-in (the series' honesty
     budget); offline scripted evidence is the card's binding one.

## Verification

- Profile: **local-real** (a real temp reports dir with real fs writes through the REAL tool, real
  conf fixture files in packages/config, offline scripted fakes for the models — no infra, no
  keys) plus **opt-in live** (infra up; `bun run start -- --ask` a report request; the answer MUST
  name a file that exists; manual).
- Evidence:
  - `report-tools.test.ts` (offline): slug normalization (accents → ascii, separators/dots/`../`
    flattened, length cap 64, empty-title fallback), filename shape `{class}-{slug}-{UTC}.md`,
    in-dir containment assert after join, verbatim content + no trailing rewrite, absolute path
    returned, same-second collision → `-2` suffix (injected `now`), whitespace content →
    `ToolInputParsingError` naming `content`, extra key / unknown class / wrong types rejected,
    `.strict()` conversion emits `additionalProperties: false`, reportsDir created on demand, a
    blocked dir (a FILE occupying the path) → verbatim relay.
  - packages/config: conf fixture accepts `reports: { path: … }`, accepts a conf WITHOUT it,
    rejects a non-string path naming the dotted field.
  - `resolveReportsDir` unit suite: absent/null conf → `paths.reports`; absolute path verbatim
    (byte-identical, no normalize/trim); relative path → `join(cwd, path)` (cwd injected, not
    process-read — deterministic).
  - Runtime suite: redactor spec pin (name/description/tools/skills/no-permissions/model) PLUS the
    anti-coalescing pin — spec `model` `toBe` the injected reportWriter INSTANCE (dist
    langsmith--RbtjNdQ.js:4452/:4464 coalescing otherwise silently substitutes the orchestrator's),
    one delegated redactor turn witnessed through the reportWriter responder; the DEFAULTED harness
    (scripted.ts) keeps agent-runtime AND skills-wiring call sites green untouched; converted-schema
    sweep over the adapted ONE tool; scripted TWO-STAGE run (domain task → redactor task →
    aggregate → file written + path in the final answer) and scripted EMPTY-HANDOFF refusal
    (zero `write_report` calls, limitation text); console spy around both runs asserting zero
    `console.log`/`warn`/`error`; no-unresolved-`{{` extended to the redactor's turns; domain
    subagents' seven-tool pins byte-unchanged.
  - Resolver/boot literal updates green at seven answers INCLUDING the extended
    existsSync(paths.reports) touch-nothing case; repl purity suite untouched-green (narrowly: it
    holds the REPL contract against its fake runtime; real-tool channel silence is the spy's).
  - Gates G1–G4 green; root `bun run test` 4/4.
- Rationale: everything the slice owns — schema, filename composition, containment, the write
  itself, the spec fields — is deterministic against a temp dir and scripted models; only the
  model's actual routing and prose fidelity need live eyes, and the file's existence is the live
  oracle (arguably even stronger than the answer text).

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| WHERE reports live (default) | `src/resolve-paths.ts` | seventh DERIVED answer: `reports: join(base, "reports")` (derived, NO env key — like `skills`); "six answers" doc → seven | `node:path` | resolver literals + `pathsFor` updated green; the touches-nothing case EXTENDED (`existsSync(paths.reports)` false) |
| The CONF override | `packages/config` (`ConfDefinitionSchema`) + the standalone `resolveReportsDir` module, called from `main.ts` | optional whole key `reports: { path }`; conf-absolute verbatim / conf-relative vs cwd; the composition is a PURE tested function (the embeddings-file pattern), NOT main-local glue and NOT conf-blind resolve-paths | `config` | package fixture cases + the `resolveReportsDir` unit suite |
| The write tool | `src/agents/tools/report-tools.ts` (new) | `makeReportTools(reportsDir, opts): { writeReport: KpiTool<string> }`; `.strict()` `{title, reportClass, content}`; filename composed tool-side (slug/UTC/suffix), mkdir-on-demand, absolute path returned, disk errors relayed verbatim | `kpi-tools` (`KpiTool`, `parseToolInput`), `errors.ts`, `node:fs` | the new offline temp-dir suite |
| The redactor | agent layer (EXPORTED builder beside `createAgentRuntime`; NOT `domain-subagents.ts`) | `SubAgent` spec: name `redactor`, ES description, `tools: [writeReport]`, `skills: ["/reporting/"]` (runtime-owned `REDATOR_SKILL_SOURCES`), NO `permissions`, `model: deps.models.reportWriter` | deepagents, report-tools, prompts-binding | runtime spec pins + the INSTANCE identity pin (anti-coalescing) + scripted delegation |
| The harness seam | `src/agents/__tests__/scripted.ts` | `AgentRtHarnessOptions` gains a DEFAULTED `reportWriter` responder + a DEFAULTED temp `reportsDir` — the 12 `agentRtHarness(` sites (agent-runtime + skills-wiring suites) stay untouched-green; the anti-coalescing pins live in the redactor suites | ScriptedChatModel | harness-defaulted pins + the reportWriter-instance `toBe` pin |
| The prompt | `agents/prompts/report-writer.md` (authored) + `reportWriterPrompt(): string` | tracked template, ZERO placeholders, bound through the binding module; the `reporte-<class>` dir mapping stated in the text; two-armed write/refusal contract | prompts-binding | amended :44-50 pin (incl. the real `/reporting/reporte-ejecutivo/` path) + no-unresolved-`{{` |
| The routing line | `agents/prompts/orchestrator.md` | one appended rule WITH ORDERING (analyses first when the cold thread has none → ONE `redactor` task → relay the path); no new `{{` token | — | orchestrator prompt pins stay green + the two-stage scripted pin |
| The override composition | `src/agents/reports-dir.ts`-style standalone module (new) + `main.ts` (one call) | `resolveReportsDir(conf, fallback, cwd = process.cwd()): string` — absent→fallback, absolute verbatim, relative→`join(cwd, path)`; conf-blind resolver untouched | `config` types | `resolveReportsDir` unit suite (absent / absolute / relative / no-normalize) |
| The third model role | `main.ts` | `models.reportWriter` built via `roleModel(conf, "reportWriter")` — eager key read at startup, stated in the file's key-reads doc | `chat-model` (unchanged) | server `check-types` + startup fail-naming behavior (live) |
| The report class procedures | S5's `reporting/*` SKILL.md (unchanged) | consumed via `skills: ["/reporting/"]`; the prompt POINTS, never restates | S5 content | SkillsMiddleware block names the three skills in the redactor's system message |

### Illustrative shape

```ts
// resolve-paths.ts — seventh answer (derived, conf-blind)
reports: join(base, "reports"),

// reports-dir.ts-style module — the PURE composition, its OWN unit suite
export function resolveReportsDir(
	conf: ConfDefinition | null | undefined,
	fallback: string,
	cwd: string = process.cwd(),
): string {
	const p = conf?.reports?.path;
	if (p === undefined) return fallback;
	return isAbsolute(p) ? p : join(cwd, p); // absolute verbatim; relative vs cwd — never normalized
}

// main.ts — one call beside the embeddings conf read
const reportsDir = resolveReportsDir(result.config.conf, paths.reports);

// agent-runtime.ts — deps gain the writer's two seams
models: { orchestrator: BaseLanguageModel; subagents: BaseLanguageModel; reportWriter: BaseLanguageModel };
reportsDir: string;
const REDACTOR_SKILL_SOURCES = ["/reporting/"] as const;

// report-tools.ts — the whole tool in one factory
const REPORT_CLASSES = ["ejecutivo", "anomalias", "bajo-demanda"] as const;
export function makeReportTools(reportsDir: string, opts: { now?: () => Date } = {}): { writeReport: KpiTool<string> } {
	return {
		writeReport: {
			name: "write_report",
			description: "Escribe un reporte en Markdown como archivo .md dentro del directorio de reportes y devuelve su ruta absoluta. Úsalo UNA vez, con el markdown completo.",
			schema: ReportInputSchema, // { title: trim 1..120, reportClass: enum, content: min 1, non-whitespace }
			invoke: async (raw) => {
				const input = parseToolInput(ReportInputSchema, raw);
				const name = `${input.reportClass}-${slug(input.title)}-${stamp(opts.now?.() ?? new Date())}.md`;
				const target = join(reportsDir, name);
				const allocated = await allocateUnique(target); // exists → -2, -3 … before the extension; NEVER overwrites
				mkdirSync("the FILE's parent", { recursive: true });
				if (dirname(allocated) !== resolve(reportsDir)) throw mapToolError(/* internal guard — unreachable by construction */);
				writeFileSync(allocated, input.content, "utf-8");
				return allocated; // the ABSOLUTE path; the tool prints nothing
			},
		},
	};
}

// prompts-binding.ts — the no-placeholder binding
export function reportWriterPrompt(): string { return reportWriterTemplate; } // zero tokens, by design
```

### Design constraints

- Coordination hidden from callers: main resolves ONE reports dir and injects the model + dir; the
  tool owns the filename/containment/never-overwrite policy; deepagents-relative group paths stay
  runtime-owned constants (S3 boundary held).
- Deliberately separated: the write surface (disk policy — security, naming, collision) vs the
  redactor (model identity, procedure pointers) vs the location (resolver default vs operator
  override) — three change reasons.
- Existing capabilities evaluated: deepagents' builtin `write_file` under a SECOND allowed-write
  rule was the stack alternative — rejected outright (see Alternatives: key exposure + global
  replacement hazard); app-owned tool over a fixed root is a smaller, gateable surface.
- The runtime's backend is UNCHANGED from S5 — the redactor rides the same one instance; no new
  backend, no permissions anywhere.

### Alternatives considered

- **A `permissions` entry permitting `write_file` under the reports dir on the redactor**: rejected
  — subagent permissions are a FULL REPLACEMENT (S5-pinned), so any list must re-state the
  deny-write rule verbatim and adds a whole fs-write surface the model can aim anywhere the rule
  pattern permits; `write_report` is one named contract (title/class/content only) — no path
  parameter, no traversal surface, no `/**` pattern to reason about.
- **`write_report` on the ORCHESTRATOR**: rejected — the orchestrator delegates and aggregates; a
  long-form composer is a different loop (read skill → aggregate → write) that would bloat the
  delegator's own graph; the README tree has the redactor as its own branch.
- **`search_company_context` (+ KPI tools) on the redactor**: deferred with a named trigger
  (Constraints) — the task description already carries verified analyses; capability added on
  evidence of a live run fabricating grounding, not speculatively.
- **Filename = content-hash or slug only**: rejected — the timestamp prefix gives the future
  frontend a natural sort order and the operator a human-greppable name; a second `.`-suffix
  policy (`-2`) makes "never overwrite" hold even under a repeated identical ask.
- **Conf-ONLY location (no resolver answer)**: rejected — `resolve-paths` is "the app's only
  statement of where things are"; a location with a coded default in main (or necessarily
  routes-differently between a fresh and a configured clone) would fork that charter. Seventh
  derived answer + keyword search reveals every location in one file, and the override is data
  composed in main, exactly like every other operator-given path.
- **Lazy reportWriter key read**: rejected (Constraints) — the construction-time model reference
  makes true laziness a deepagents-surgery problem, and the eager failure surfaces before serving,
  consistent with the file's stated fail-loud posture.

## Risks

- **The eager key read makes an unrelated startup stricter**: a conf whose reportWriter names a
  keyless provider now fails EVERY boot, even question-only days. Accepted (documented in
  `main.ts`'s doc paragraph) — the role is schema-required, the placement is the committed
  chat-model decision, and the alternative is a runtime that serves until it doesn't.
- **write_report is a real disk write reachable by a model**: mitigations are all in-contract —
  no path parameter (composition ends in exactly one root), containment assert, never-overwrite,
  `.md` only, non-whitespace content; residual risk is CONTENT (the model writes what it writes)
  and VOLUME (many reports). No catalog/cleanup tool in this slice — the operator sees them via
  the filesystem; revisited only with evidence.
- **A omitted harness/runtime seam fails SILENTLY, not red**: deepagents coalesces an absent
  subagent model to the default (dist:4452/:4464) and deepagents' option bags tolerate absent
  fields — the anti-coalescing `toBe`-instance pin and the delegated-turn-through-the-responder
  pin are the directed guards; removing the seam later cannot regress without breaking them.
- **The overwrite-suffix is per-call, not transactional** (`allocateUnique` then write): two
  processes racing the same name could both see it free. Accepted — the runtime is one process,
  one agent loop at a time; a multi-process server would reopen this with the reports-dir tenant
  question.
- **The orchestrator may route non-report work to the redactor** on a borderline ask: the routing
  sentence names the trigger ("asks for a delivered report"), the task tool description states
  what the redactor does, and a mis-route is visible in the answer (a file was written) —
  cheaply correctable in S7's docs pass if live runs drift.
- **Converted-schema surface grows**: `write_report` goes through `z.toJSONSchema` like the
  domain seven; the existing sweep test covers it (enum arrays and `.strict()` shapes converted
  clean in S2/S4 precedent), but a new keyword conflict would appear in the RUNTIME suite, not
  the tool suite — the sweep-over-the-adapted-surface pin is delivery-b work, not optional.

## Out of scope

- Scheduling/periodic report generation; any HTTP/frontend surface (the frontend reads
  `reports/` directly as its future integration with this directory); a report LISTING or
  read-back tool; the redactor carrying KPI or context-search tools (trigger recorded);
  `llm.reportWriter` schema relaxation (zen-only kpiGenerator rule untouched; reportWriter may be
  any provider — already so); AGENTS.md + README + docs pass (S7, including naming
  `write_report` and the reports dir there); the Postgres checkpointer swap.
