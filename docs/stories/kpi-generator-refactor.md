# `kpi-generator` becomes a library with three proven seams (data, chat model, writer)

- Status: Shaping

> Shape proposal — not yet approved by the user. Decisions A–D below are open
> and carry recommendation + consequences.

## Outcome

`packages/kpi-generator` exposes a small, self-describing public API: one
orchestrating entry (`generateLayer`) plus its option/result types and three
seam types (`DataSource`, `ChatModel`, `LayerWriter`). Callers pass a
data-integration instance, the **plain `Config` value** (not a
`ConfigLoader`), and any LangChain chat model; OpenCode Zen construction moves
to `apps/server` and the package drops `@langchain/openai`. Broader providers
(openai/google/ollama) become app-side construction only. SQL errors are
classified (syntax / missing object / dialect / other) and fed into the retry
reason so the LLM can fix the SQL. Internals — prompts, parsers, context,
budget, probe — become private.

Non-goal: no LangChain "session/service-cache" mechanism (no such API; unique
prompts defeat model caches). A note that callers may pass their own cached
`ChatOpenAI` instance suffices. The `generated.log` trigger stays in `boot`,
unchanged. Execute-validate probing (the acceptance gate) stays.

## Constraints

- Surface pin: package consumes `config` (+ data-integration types only);
  `surface.test.ts` must keep failing `node:fs`/`js-yaml` imports.
- Must not break app semantics (held by `boot.test.ts`): `generated.log`
  written on throw too; boot throws on failed generation; `--force-gen` +
  `layer.bak` + both-dir clear; per-stage call counts in `generated.log`; seed
  read via `getConf()`.
- Dedupe: a KPI that already exists in `config.kpis` from a prior run is kept
  and the new duplicate is discarded (`existing-id`); make this first-class.
- Docs to update on contract change: `packages/kpi-generator/README.md`,
  `AGENTS.md:9,37,82`, `docs/CONTEXT.md:59-67`, `docs/PROJECT.md:28,59,63`,
  `docs/stories/kpi-generation-package.md`,
  `docs/stories/server-boot-pipeline-and-layout.md`.

## Public API (proposed)

```ts
// packages/kpi-generator/src/index.ts — everything else becomes internal.

/** Minimal structural seam any LangChain chat model satisfies (verified against
 *  @langchain/core 1.x: ChatOpenAI / ChatGoogleGenerativeAI / ChatOllama all fit). */
export interface ChatModel {
	invoke(prompt: string): Promise<{ content: string | Array<{ text?: string }> }>;
}

/** What the write path needs, structurally satisfied by a `ConfigLoader`. */
export interface LayerWriter {
	write(kpis: readonly KPIDefinition[]): Promise<void>;
	writeDomains(domains: readonly DomainDefinition[]): Promise<void>;
}

/** The narrow data-integration the package actually calls. Satisfied as-is by a
 *  `DataIntegration` (public-method structural check); fakes build it in tests. */
export type DataSource = Pick<DataIntegration, "catalog" | "describe" | "probeQuery">;

export interface GenerateLayerOptions {
	data: DataSource;
	/** Plain `Config` — exactly what `ConfigLoader.get()` returns. Cold-start pass. */
	config: Config;
	model: ChatModel;
	writer: LayerWriter;
	/** Stage A: catalogue size (required to run Stage A) and optional seed names. */
	domainCount?: number;
	domainNames?: readonly string[];
	/** Supplied ⇒ Stage A is skipped and Stage B is restricted to these catalogue ids. */
	domains?: readonly string[];
	/** Whole-run LLM call ceiling (shared across stages internally). Default 30. */
	maxCalls?: number;
	maxRetries?: number; // default 2, so 3 rounds per candidate
	maxKPIsPerDomain?: number;
	valuesLimit?: number;
	maxValueChars?: number;
	now?: () => Date;
}

export interface StageResult {
	written: string[];
	skipped: SkippedKPI[]; // kind + reason + domain, as today
	llmCalls: number; // charged (transport failures refunded)
	llmAttempts: number; // every HTTP attempt
	summary: string;
}

export interface LayerResult {
	outcome: "committed" | "transport" | "rounds" | "budget";
	domains: StageResult | null; // null when Stage A was skipped
	kpis: StageResult;
	/** Run totals — obvious, rather than read from a shared budget object. */
	runTotals: { llmCalls: number; llmAttempts: number };
}
```

## Proposed structure

```
packages/kpi-generator/src/
  index.ts          — the only public barrel; options/result/seam types only
  run.ts            — generateLayer: orchestration, dedupe, run-scoped budget
  stage-domains.ts  — Stage A ladder → writeDomains
  stage-kpis.ts     — Stage B ladder → accepted KPIs (write via run)
  budget.ts         — internal run counter (reserve/refund/ceiling) — no longer exported
  context.ts        — buildDataContext / scopeQuery / buildRetryContext — internal
  prompt.ts         — proposal/retry prompts + parsers — internal
  probe.ts          — execute-validate gate, engineCause — internal (may rename)
  classify.ts       — NEW: SQL error classes (syntax / missing-object / dialect / other)
  parameters.ts     — dateWindow / verificationParameters — internal
  __tests__/        — unit suites over fakes; one small real-DuckDB fidelity suite
scripts/run-pilot.ts — fate per decision D
```

## Delivery slices

1. **LLM seam move.** Package accepts `ChatModel`; Zen client + session id move
   to `apps/server` (`src/llm/zen.ts`); the package drops `@langchain/openai`;
   `boot.ts` passes a real chat model. Existing entry shapes still work (types
   renames only). — Verification: `bun --filter=kpi-generator run test`
   (llm/prompt suites), `bun --filter=server run test` (boot suite),
   surface gate asserting no `@langchain/*` import and no `node:fs`.
2. **API reshape.** Single `generateLayer` with plain `Config` + writer port +
   requested-domains param; internals made private; tests reorganized onto
   fakes, small real-DuckDB fidelity suite kept. — Verification: package suite
   (~139 cases reorganized, same count or better), boot suite green, root turbo
   `bun run test` green.
3. **Classification + cleanup.** `classify.ts` promoted into the retry
   reason; budget-result normalization (absolute vs delta fix); probe naming;
   `run-pilot` per decision D; README/AGENTS/CONTEXT/PROJECT/stories updates.
   — Verification: new unit tests for classification; prompt suite green;
   grep-able doc updates.

## Verification

- Profile: **local-real** (real DuckDB over temp files, real `ConfigLoader` on
  temp roots, LLM faked — current practice, no infra needed).
- Evidence: root `bun run test` (4/4 packages) stays green; `boot.test.ts`
  holds app semantics across every slice; the rewritten `surface.test.ts` holds
  the dependency boundary; new tests for SQL classification.
- Rationale: the seams callers care about (boot ↔ package, package ↔ engine)
  are both exercised by the two suites that already exist.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Orchestration: A→B order, dedupe, run budget | `run.ts` (`generateLayer`) | `GenerateLayerOptions`/`LayerResult` | stages, budget | boot suite + package run tests |
| Domain catalogue proposal (Stage A) | `stage-domains.ts` | internal, writes via `LayerWriter` | config types | domains unit tests (fakes) |
| KPI proposal ladder (Stage B) | `stage-kpis.ts` | internal, returns accepted KPIs | stage-domains output (in memory) | generate unit tests (fakes) |
| Retry-ladder budget (ceiling/refund) | `budget.ts` (internal) | not exported | — | run tests assert `runTotals` |
| Data context + scope | `context.ts` (internal) | `DataSource` seam | data-integration types | context tests (fakes) |
| Candidate acceptance gate (execute-validate) | `probe.ts` (internal) | uses `data.probeQuery` | engine cause chains | real-DuckDB fidelity suite |
| SQL error classification → retry reason | `classify.ts` (internal) | classifies an `Error`, not a live engine | — | new unit tests |
| Provider selection (Zen/OpenAI/… ) | **`apps/server`** (moved out of package) | `ChatModel` | LangChain in server only | boot suite |

### Illustrative shape

```ts
// classify.ts (internal)
export type SqlErrorClass = "syntax" | "missing-object" | "dialect" | "other";
export function classifySqlError(engineMessage: string): SqlErrorClass;
// run.ts uses: reason = `${classifySqlError(cause)}: ${engineCause(error)}`
```

Stages exchange the domain list **in memory** (Stage A's written catalogue is
Stage B's iteration input); the passed plain `Config` supplies `conf` seed and
existing KPI ids for dedupe. No re-`get()` inside the package.

### Design constraints

- Coordination hidden from callers: stage ordering, budget sharing, dedupe,
  provenance stamping — all inside `generateLayer`.
- Responsibilities deliberately separated: classification is a pure function
  (no engine needed → unit-tested); probing stays engine-bound (fidelity gate).
- Public surface justified by: the three seams + one entry + option/result
  types. Everything else is implementation.
- Existing capabilities evaluated: LangChain 1.x chat models all satisfy
  `ChatModel` (verified in dist); model-level cache exists but is worthless for
  unique prompts — rejected; no session API exists — rejected.
- Note preserved in README: to share a transport-level cache, pass your own
  `ChatOpenAI` with `cache:` from the caller; the package does not own caching.

### Alternatives considered

- Package side-effect-free (decision A(b)): returns accepted definitions, app
  writes. Cleaner package, but grows `boot` and moves skip classification and
  write-failure semantics app-side. Deferred unless the user picks it.
- Two entry functions + shared budget injected (decision B(1)): keeps boot log
  code untouched but re-exports a budget concept — the thing the user flagged
  as unexplained.
- Judge: single orchestrating entry wins on both simplicity and the shared
  ceiling (MAX_COUNT=9 derivation survives).
