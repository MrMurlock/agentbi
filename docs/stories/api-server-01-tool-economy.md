# The agent's data-tool spend buys the right evidence, on correctly-typed references

- Status: Ready (shaped + user-sequenced FIRST; pending design challenge)

## Outcome

Every agent turn gets its answer with less wasted tool traffic. Specifically: describe_reference reports **real** column types on every reference (including query-derived ones), so its numeric mean/median/stddev statistics actually appear; `read_reference` can page (offset) instead of giving the model only the first N rows; the prompts and skills rank filter-on-reference over re-invoking `get_kpi` for the same data, introduce `describe_database` as a needs-based tool instead of an unconditional rule, and surface the KPI `visualizationType` where chart specs are chosen; and every agent-created operation is booked to the run's real thread id (ADR-0003's session channel closed: the startup-singleton tools learn the session per invoke). The model-visible payload budgets shrink because the same one tool call that used to be followed by a blind `describe_database` dump (~17 tables / ~153 cols) is no longer mandated.

Who can observe it: the developer, through the two packages' offline suites and the data-integration engine tests on a real in-process DuckDB; and the thesis user, through visibly leaner tool traces and coherent `describe_reference` statistics in any live run.

`data-integration`'s public export list (the surface test's closed list) changes by **zero** exports: the engine bug is internal. This card spans `packages/data-integration` AND `apps/server` — it stays **one card with two test tracks**.

## Scenarios

1. Given a reference created from a **query** (`get_kpi` / `operate_reference` / native-SQL probe), when `describe_reference` runs, then every column's `type` is a real DuckDB type string (`VARCHAR`, `BIGINT`, `DOUBLE`, …), never `"[object Object]"`, and numeric columns carry `mean` / `median` / `stddev` — because the engine's `describeQuery` maps `columnTypeJson`'s returned descriptor object to the same canonical strings the table-path produces (the regex on `kernel/facade.ts:792` then matches, restoring statistics).
2. Given the describe-query regression test, when it runs, then it asserts **type strings** of a query-derived reference, not column names only (closing the `describe-query.test.ts:113` hole).
3. Given `read_reference`, when called with `offset` (and limit), then the returned rows are the paged slice; without offset, behavior is byte-identical to today (first `limit` rows).
4. Given the subagent prompt (rule 2) rewritten, when an agent reasons about an existing reference, then it consults `describe_reference` on it; `describe_database` is called only when a planned operation (typically a join) reaches tables beyond the reference's own columns — the ~153-column payload is no longer a per-turn checkpoint.
5. Given the prompt/skill guidance added, when the same KPI needs different-grain numbers, then the model prefers `operate_reference` (filter/aggregate, including `sample method:"last"` for tail rows) over repeated `get_kpi` calls; re-calling `get_kpi` for per-month slices of a parameterized KPI (`start_date`/`end_date` required) remains the legitimate path — the guidance ranks, it does not forbid.
6. Given a KPI declares `visualizationType`, when the domain subagent or reporting skill picks a `create_plot` spec, then the declared visualization drives the spec's chart type (surfaced by one clause in the subagent prompt's rule 4 and the `/analysis/plotting/` skill).
7. Given a run whose conversation thread is `repl-x` or an API session id, when ANY of the six tools creates a derived operation, then that operation is booked to facade provenance with that session id — via each tool's per-invoke context, not the dead construction-time `options.session` supplier (which is deleted).

## Constraints

- **Engine fix is internal to `packages/data-integration`**: `structured-engine.ts:116-126` (`describeQuery`) and the resulting statistics path in `kernel/facade.ts:791-792`. No export list change; the surface test must stay green and its closed list unamended.
- **Owner of the facade-level paging**: `read_reference` gains only `offset` in `ReadReferenceInputSchema` (`apps/server/src/agents/tools/op-schemas.ts`) — kernel `ReadOptions` already carries it. The deliberate-exclusion header (lines 4-16) is updated to name `offset` as now-exposed; limits stay ≤100, sample cap stays 10.
- **Per-run session channel — mechanism decided**: `KpiTool.invoke` gains an optional second argument `{ sessionId?: string }`; the LangChain adapter (`asLangChainTool` in `domain-subagents.ts`) reads the standard per-invoke `config.configurable?.thread_id` (the graph hands every tool call its own `RunnableConfig`) and forwards it. `MakeKpiToolsOptions.session` (`() => string | undefined`, defaulted `() => undefined`, never passed in production — `agent-runtime.ts:148`) is DELETED, closing ADR-0003's dead default. No deepagents path is named in `kpi-tools.ts` — the adapter is the only importer of the graph config shape.
- **Prompt/skill edits are content-only**: `prompts/subagent.md` (rules 2-3), `prompts/orchestrator.md` unchanged, `/analysis/plotting/SKILL.md` one clause. Tool names, schemas and skills paths never leave the established conventions.
- Per-run session reaches the tools without changing the tools' singleton status: shared one-data-layer tools stay startup objects — the session is per-call data, not per-thread state.
- Bun stays at 1.3.10; nothing here touches pg/Prisma/deepagents/checkpointer.
- Out of scope: HTTP/SSE (card 4), run events (card 2), persistence (card 3), new tools, `nativeSql` semantics, `where`/`sort` on `read_reference` (only `offset`, decided), prompt renaming, frontend.

## Delivery slices

1. **Engine type-string fix + real-strings test** (`packages/data-integration`) — verification: unit suite green including the new query-derived type assertions (scenarios 1-2); `bun --filter=data-integration run test` green.
2. **Paging + per-run session channel** (server tools + adapter, `MakeKpiToolsOptions.session` deleted) — verification: `src/agents/tools/` suites green over the offset and the session booking; `bun --filter=server run test` green (gates G1-G4 untouched).
3. **Prompt/skill guidance** (rules 2-3, plotting clause) — verification: `prompts-binding.test.ts` and skills-wiring suite green; manual-observable: one live `--ask` trace shows no unconditional `describe_database` and reference-first filtering.

## Verification

- Profile: **local-real** (both tracks), with one **manual-observable** trace for slice 3.
- Evidence: `bun --filter=data-integration run test` (real in-process DuckDB on temp roots — the repo's standard engine seam, no network) and `bun --filter=server run test` for the tool/adapter/suites (offline, Memory adapters); the live tool trace is the only thing fakes cannot speak.
- Rationale: the type bug and the offset are engine-facade behavior — the faithful seam is the real engine, not a mock; the per-run session channel is exercised as `invoke(input, {sessionId})` directly (the graph config hand-in is the adapter's three lines, checked by a dedicated adapter test). The prompts' effect on a real model is inherently human-inspectable.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Canonical type strings from a query descriptor | `packages/data-integration` engine (`describeQuery`) | maps `columnTypeJson`'s object → same strings as the table path | duckdb client only | engine unit suite (real DB) |
| Paged reads | `kpi-tools.ts` `readReference` + `op-schemas.ts` | `ReadReferenceInput { referenceId, limit?, offset? }`; kernel `ReadOptions.offset` passthrough | data-integration facade read | tools suite |
| Per-invoke session booking | `kpi-tools.ts` (invoke context) + `domain-subagents.ts` adapter | `invoke(input, { sessionId? })`; adapter extracts `config.configurable.thread_id` | langchain tool config only | tools + adapter suites |
| Guidance content | `prompts/subagent.md`, `skills/analysis/plotting/SKILL.md` | template placeholders unchanged | prompts-binding | binding/skills-wiring suites + live trace |

### Illustrative shape

```ts
// kpi-tools.ts — the record contract grows by an OPTIONAL context; defaults keep every
// direct-invocation test site compiling unchanged
export interface KpiTool<O = unknown> {
  name: string;
  description: string;
  schema: z.ZodTypeAny;
  invoke: (input: unknown, context?: { sessionId?: string }) => Promise<O>;
}

// domain-subagents.ts — the ONE place the graph's config shape is named
const asLangChainTool = (record: KpiTool) =>
  tool(async (input, config: RunnableConfig) =>
    record.invoke(input, { sessionId: config?.configurable?.thread_id }),
    { name: record.name, description: record.description, schema: /* as today */ });

// MakeKpiToolsOptions.session — DELETED (dead default; production never passed it)
```

### Design constraints

- Coordination hidden from callers: the adapter is the only module that knows how a thread id travels through the graph; `kpi-tools` speaks only `{ sessionId }` — the deepagents spelling stays out of the tool layer forever (same boundary as deepagents paths living in `domain-subagents`, never in app tool code).
- Responsibilities deliberately separated: engine typing (changes when the DuckDB client does), tool input shape (changes with model-visible budget), guidance prose (changes with observed misuse) — three failure sources, one card only because they all fix "token economy per turn" together.
- Public surface justified by: nothing new is exported from `data-integration`; the server's only public growth is `invoke`'s optional context and one optional schema field.
- Existing capabilities evaluated: per-invoke `RunnableConfig` hand-in (LangChain standard — no custom context channel invented); kernel `ReadOptions.offset` (already implemented — exposure, not re-implementation); facade `sample method:"last"` (already implemented — now named in guidance).

### Alternatives considered

- Split into two cards (data-integration bug / server guidance): rejected — one card, two verification tracks. The bug fix alone changes what describe reports; the guidance reads the fix; separate cards would interleave two review rounds over one behavioral outcome.
- Per-thread tool registries (fresh `makeKpiTools` per run): rejected — the runtime is deliberately a startup object and tools are shared (patch checked); a per-invoke context is strictly less surface than serialization of registries over a config channel.
- Expose `where`/`sort` in `read_reference` alongside `offset`: rejected — offset closes the "can't reach the tail" hole via `sample method:"last"`; the rest of the aggregation vocabulary belongs to `operate_reference`, and every window field added is prompt-budget forever.
