# Agent runtime S2 — the reference-native KPI tool surface: one merged `operate_reference`, `describe_database`, and the binder export

- Status: Done (8cbb589)
- Classification: **structural.** `packages/data-integration` gains ONE conscious surface extension
  (the named→positional binder + a SELECT guard, both already exercised by its own probe path);
  `apps/server` gains the read-only, reference-native tool set its subagents will carry. Series
  **S1→S4** — depends on S1's conf/boot (nothing of it by value at test time: tools take injected
  deps). **AGENTS.md / docs cross-updates are owned by S4.**

## Outcome

`apps/server/src/agents/tools/**` provides six read-only, reference-native tools:
`list_kpis`, `get_kpi`, `describe_reference`, `read_reference`, **`operate_reference`** (ONE merged
tool — filter/aggregate/join/sample as a discriminated union; joining and sampling are IN scope),
**`describe_database`** (whole-database schema for every subagent, no domain classification). Every
operational tool returns a derived `DataReference` (deterministic sha256, lineage-recorded) plus a
≤10-row sample. Agent-supplied SQL stays impossible: `allowNativeSql: false` (default) means the
hypothetical free-SQL tool is **not registered**. Values bind as engine parameters — never interpolated.

## Scenarios

- Given a KPI with named `:param` placeholders, when the subagent calls `get_kpi` with its declared
  parameters, then the SQL reaches the engine with bound `$n` placeholders and the tool returns
  `{ reference, sample ≤ 10, statement, kpiId }`.
- Given two identical filter operations, when the second runs, then it returns the SAME reference id
  (sha256 of parents+operation) at zero cost.
- Given a `join` whose on-columns hold incomparable types, when the agent runs it, then the tool relays
  the DuckDB binder message verbatim — kernel surfaces no typo'd type of its own.
- Given `allowNativeSql: false`, when tools are constructed, then EXACTLY the six tools exist.

## Constraints

- Packages stay agent-free: the data-integration change is the two exported helpers ONLY; the
  "no internal SQL/id helpers leak" surface test list (`quoteIdentifier`, `formatLiteral`,
  `inlineCount`, `inlineParameters`, …) is unchanged.
- Read-only posture: `purge`, `executeScript`, `ingest*` are never exposed.
- Session bookkeeping: `session` = threadId on every agent-created operation; `get_kpi`'s `tag`
  stays `kpi:<id>`; derived ops inherit parent provenance (the facade threads `session` on
  filter/aggregate/sample and on join's options).

## Interface — `packages/data-integration` (the sanctioned extension)

```ts
// packages/data-integration/src/v2/kernel/index.ts — ADD:
export { assertSelectStatement, bindNamedParameters, type BoundNamedParameters } from "./sql";
// surface.test.ts: ALLOWED_RUNTIME_EXPORTS += the two functions. Both are component-level
// operations (named binding, SELECT guard) the package's own probe path already exercises —
// exporting them gives the app ONE binder instead of a diverging copy, and gives the
// allowNativeSql seam its ready guard.
```

**Measured facade facts the tools must not get wrong**: `filter/aggregate/sample` take
`(target, input, { session? })` uniformly; `join` takes `(left, right, input, options)` (two targets).
`requireFields` checks column EXISTENCE only (`Unknown field "X" in join (left)/(right); known fields: …`);
a string-vs-BIGINT join surfaces as a DuckDB **binder error at execution** — relayed verbatim. The
kernel never computes column types, so no tool message ever claims one.

## Interface — the tools

```ts
// apps/server/src/agents/tools/op-schemas.ts (illustrative; kernel types mirrored verbatim, small subset)
export const OperateInputSchema = z.discriminatedUnion("operation", [
	z.object({
		operation: z.literal("filter"),
		referenceId: z.string().min(1),
		conditions: z.array(FilterConditionSchema).min(1),
		// FilterCondition: { field, operator: 11 kernel operators (eq|ne|gt|gte|lt|lte|in|notIn|
		// contains|startsWith|endsWith), value: scalar | scalar[] }. Conjunction only; per-condition
		// logicalOperator is NOT surfaced (re-add as a union when "or" groups earn it).
	}),
	z.object({
		operation: z.literal("aggregate"),
		referenceId: z.string().min(1),
		groupBy: z.array(z.string().min(1)).optional(),
		// facade AggregateInput.aggregations verbatim: Record<alias, { fn: sum|avg|count|min|max|stddev, field }>.
		aggregations: z.record(z.object({ fn: AggregationFnSchema, field: z.string().min(1) })),
		orderBy: z.array(z.object({ field: z.string().min(1), direction: z.enum(["asc", "desc"]) })).optional(),
		limit: z.number().int().min(1).max(1000).optional(),
	}),
	z.object({
		operation: z.literal("join"),
		referenceId: z.string().min(1),        // LEFT operand
		rightReferenceId: z.string().min(1),   // RIGHT operand — separate (facade's two-target asymmetry)
		joinType: z.enum(["inner", "left", "right", "full"]),
		on: z.array(z.object({ leftField: z.string().min(1), rightField: z.string().min(1) })).min(1),
	}),
	z.object({
		operation: z.literal("sample"),
		referenceId: z.string().min(1),
		size: z.number().int().min(1).max(10_000),
		method: z.enum(["random", "first", "last"]).optional(),
		seed: z.number().int().optional().describe("omitting it collapses unseeded calls onto one reference by the deterministic-id contract (spec AD-5); provided → a different id per seed"),
	}),
]);
// Excluded from kernel power ON PURPOSE (the ~40-line model-visible budget): per-condition "or"
// groups, limit > 1000, size > 10_000, and ANY SQL-shaped input (the allowNativeSql seam).
```

```ts
// apps/server/src/agents/tools/kpi-tools.ts (illustrative — signature and the decisive calls)
export function makeKpiTools(configLoader: ConfigLoader, dataLayer: DataIntegration, options: MakeKpiToolsOptions = {}) {
	// options: { allowNativeSql?: boolean; sampleLimit?: number; session?: () => string | undefined }
	const config = () => configLoader.get(); // ALWAYS the live memo — never a snapshot

	// 1. list_kpis — a FACTORY; domain-subagents calls makeListKpis(domain.id) per subagent.
	//    Domain-scoped BY DESIGN (the only domain-locked tool). SubAgent.tools receives the bound
	//    instance, never the factory.
	// 2. get_kpi — executes ANY KPI id (not domain-locked):
	//      const values = coerceParameters(kpi, input.parameters ?? {});      // kpi-parameters.ts
	//      const { sql, parameters } = bindNamedParameters(kpi.sqlQuery, values); // THE binder export
	//      const reference = await dataLayer.query(undefined, sql, parameters, { tag: `kpi:${kpi.id}`, session: session() });
	//      → KpiQueryResult { reference: {id, kind, rowCount, columns}, sample ≤ 10, statement: sql, kpiId }
	// 3. describe_reference — column statistics; accepts base ids AND derived ids.
	// 4. read_reference — up to 10 (max 100) rows in order.
	// 5. operate_reference — dispatch switch over OperateInputSchema:
	//      filter   → dataLayer.filter(input.referenceId, input.conditions, { session: session() })
	//      aggregate→ dataLayer.aggregate(input.referenceId, { groupBy, aggregations, orderBy, limit }, { session: session() })
	//      join     → dataLayer.join(input.referenceId, input.rightReferenceId, { joinType, on }, { session: session() })
	//      sample   → dataLayer.sample(input.referenceId, { size, method, seed }, { session: session() })
	//      → OperationToolResult { operation, reference, sample } — a DERIVED reference, payload identical to get_kpi's
	// 6. describe_database — dataLayer.catalog() (id, rowCount, provenance, ALL column names+types);
	//    optional `tables` filter; NO statistics mode (per-column stats = describe_reference, which
	//    accepts base ids; catalog() already gives rowCount per table — NO package change).
	// allowNativeSql: false (default) ⇒ the native-SQL tool is NOT registered (absence, not refusal);
	// the reserved branch would register it guarded by the exported assertSelectStatement + binder.

	// One `.catch`-shaped error mapper, agents/tools/errors.ts — the canonical repairable-string table:
	//   unknown KPI            → `No KPI '<id>'. Available: call list_kpis.`
	//   missing/typo parameter → `KPI '<id>' expects: <name: type (required? default?) …>. Supplied keys: <…>.`
	//   enum violation        → `Parameter '<p>' must be one of: <declared values>.`
	//   unknown column        → facade REQUIRE message relayed VERBATIM (no describe()-enrichment)
	//   fn on '*' non-count   → engine binder error relayed verbatim + minimal pre-hint, NO type claim
	//   unknown reference     → `Reference '<id>' is gone. Re-run get_kpi (deterministic id when the DB is unchanged).`
	//   join engine failure   → `<duckdb message>` relayed verbatim
	//   zod parse             → langchain's schema error passes through (fields + paths included)
}
```

`kpi-parameters.ts` rebuilds the deleted `ParameterSubstitution`'s guarantees (runtime slice): a
per-KPI zod object (`{ name → typed schema }`, `strict()`), declared defaults after validation, enum
membership checked against the KPI's declared `values`, and a `ToolInputParsingError` whose message
names the expected bag. Injection prevention = every value reaches the engine as a bound parameter,
never as SQL text.

## Delivery slices (this card IS slice 2)

1. **The surface extension + all six tools + the parameter/error modules.** Tools are invoked
   directly by tests — no agents, no prompts, no chat model.
   verification: Memory adapters (`MemoryStructuredStore`/`MemoryLineageStore`) + committed-fixture
   catalogue/KPI yamls on a temp-root `ConfigLoader`; NO keys, NO network.

## Verification

- Profile: **pure-plus** (in-memory adapters; an optional real-DuckDB suite can follow behind the
  repo's existing find-glob pattern).
- Evidence: the AC set below; `packages/data-integration` surface tests updated to the two new
  allowed runtime exports; gates G1–G4 green; root `bun run test` 4/4.
- Rationale: every tool operation is deterministic against in-memory stores; the binder's quote-aware
  semantics are the only package-behaviour claims and they are kernel-tested.

## Acceptance criteria

1. Binder export via the public surface: `::casts`, string literals, and `--` comments untouched amid
   `:name` binds; a missing value fails before execution; repeated names bind each occurrence.
2. `get_kpi` echoes `$n` placeholders (never interpolation), payload shape per the interface above;
   identical re-invocation → the same reference id.
3. Every `operate_reference` case dispatches to the correct facade call with `{ session }` (join with
   two operands); result is `kind: "derived"`; payload identical to `get_kpi`'s (+ `operation` echo).
4. Join: unknown left/right on-field → facade message relayed VERBATIM; unknown right reference →
   repairable row; engine-level type mismatch → verbatim DuckDB binder message (no pre-flight type check
   exists — documented); duplicate right-side columns arrive aliased (kernel `buildJoinSelect`).
5. Sample: seeded twice → same reference id; different seed → different id; unseeded calls collapse onto
   one reference by the deterministic-id contract (spec AD-5) — by design; non-positive size →
   refused by the input schema; `first/last/random` all dispatch.
6. Aggregate: `Record<alias, {fn, field}>` passes through verbatim; `limit` above 1000 refused by the
   input schema; `"*"`+count accepted (grand total); `"*"`+sum → relayed engine error with the
   no-type-claim hint.
7. Filter: all 11 operators exercised over the real 20-row fixture; conjunction order stable.
8. `describe_database`: full base-catalog listing (id, rowCount, provenance, ALL columns) over Memory
   adapters with NO package change; `tables` filter narrows; unknown `tables` id → repairable hint;
   NO statistics mode (per-column stats = `describe_reference`).
9. Error discipline: every canonical row produced verbatim; unknown-reference-after-restart simulation
   (fresh facade, same durable base) recovers by re-running `get_kpi`.
10. `list_kpis` reads the live memo (no snapshotting); `get_kpi` answers ANY KPI id (not domain-locked).
11. `makeKpiTools` registers exactly the six KPI tool names above — nothing else when
    `allowNativeSql=false` (default); the native-SQL tool adds a seventh under `allowNativeSql=true`.
    Domain subagent composition is S3's AC (as amended by rag-s4).
12. Gates G1–G4 green; `bun run test` 4/4; no `@/*` aliases; Biome style; packages stay agent-free.

## Out of scope

- deepagents wiring, prompts, chat models beyond S1's construction-only factory (S3), REPL (S4).
- `sample_reference`/`join_reference` as SEPARATE tools (merged by decision), `purge`/`executeScript`
  exposure (never), reference GC (runtime business).

## Risks

- The merged tool's dispatch switch is the single choke point — a missed union case is a TS
  exhaustiveness violation; pinned with a `satisfies never` guard.
- Facade asymmetries (join's two operands; no type pre-check) are documented so upstream changes hit
  tests first, via the surface tests' new membership.
