# Flat `filter/aggregate/join/sample` tools replace the `operate_reference` union

- Status: Ready

## Outcome

The model's data-operation boundary is four flat tools with plain object schemas
(`filter_reference`, `aggregate_reference`, `join_reference`, `sample_reference`) — no
top-level union anywhere — so mimo-v2.5 stops inventing wrapper keys
(`{join: "<stringified payload>"}`) and stringifying nested arrays. `operate_reference`
is removed from the entire surface — tools, subagent wiring, skills docs, prompts,
tests — AND from every production string and doc that teaches it. The data layer
(`packages/data-integration`) is untouched; every tool still calls
`dataLayer.filter/aggregate/join/sample` identically. Domain subagents go 8 → 11 tools.

Non-goal: NO model-specific repair code — no unwrap-if at the tool boundary, no
tool-call rewriting for mimo. The only tolerance kept is the GENERAL field-level one
that is already JSON-schema-visible.

## Scenarios

- Given `(await z.toJSONSchema(<tool schema>))` for each of the four tools, when inspected, the schema has NO top-level `oneOf` (and no top-level union), and each shaped field (arrays/objects) serializes with a string-accepting branch.
- Given a model call with `conditions` as a JSON-encoded string (`"[{\"field\":…}]"`), when the tool's `invoke` runs, the string is parsed-then-validated and the data layer receives the same shape as the array form.
- Given a garbage string (non-JSON, or a JSON scalar) for a shaped field, when validated, the detailed per-path error surfaces (the current `shaped()` behavior — nothing thrown inside the transform).
- Given each of the four tools invoked with a valid input, the corresponding `dataLayer.filter/aggregate/join/sample` is called with the equivalent kernel input and a result carrying a literal `operation` field (`"filter"|"aggregate"|"join"|"sample"`) beside `{ reference, sample }` — so the skills doc's `{operation, reference, sample}` teaching stays valid verbatim.
- Given an aggregate input naming `field: "*"` on a non-count fn (and filter/join/sample equivalents), `UnknownReferenceError` routing (unknown-reference id → the describe-first remediation message) applies to ALL four tools, unchanged from today.
- Given the aggregate tool's description, it carries the star-aggregation pre-hint (`"*"` accepted by the kernel under `count` only) — that hint lives in `aggregate_reference` ONLY, redistributed from the former union tool's single description.
- Given any agent (domain subagent wiring), the tool name `operate_reference` resolves to nothing; the subagents carry `list_kpis`, `get_kpi`, `describe_reference`, `read_reference`, `filter_reference`, `aggregate_reference`, `join_reference`, `sample_reference`, `search_company_context`, `create_plot` (the redactor keeps `write_report` only).
- Given `plot-tools.ts`'s over-cap remedy string, it says "aggregate or filter it via `filter_reference` / `aggregate_reference`" — no production string, test pin, prompt or skill/doc names the removed tool anywhere under `apps/server` or `docs/` (AGENTS.md, CONTEXT.md, PROJECT.md included).
- Given a resumed OLD checkpoint whose last AIMessage holds a PENDING `operate_reference` tool_call, thread resume hits ToolNode's unknown-tool error on that message. This is the REAL backward-compat failure mode: an in-flight conversation interrupted at that exact point cannot resume cleanly. Still accepted (no shim, per the no-repair directive) — but it is named honestly, not waved away as cosmetic: it requires an old thread frozen mid-tool-call, and the error surfaces once, not per message.

## Constraints

- Simplify the boundary, never repair the model (user directive): no unwrap-ifs, no tool-call fixups keyed on a model's quirks.
- Field-level tolerance must stay JSON-schema-**visible**: `z.preprocess` is banned by the static `z.toJSONSchema` gate (langchain validates tool_call args against the static schema before `invoke`; preprocess is silently dropped). The proven pattern in `src/agents/tools/op-schemas.ts` stays: `shaped(<shape>)` = `z.union([<shape>, z.string().transform(unwrap).pipe(<shape>)])` → `anyOf: [<shape>, {"type":"string"}]`.
- Scalar fields (`join`'s per-entry `leftField`/`rightField`, a condition's scalar `value` string) are deliberately NOT unwrapped; a condition's `value` keeps its scalar/list union as today.
- Kernel mirror verbatim — field names, operator vocabularies, bounds (limit ≤ 1000, sample ≤ 10 000) copied from the current `OperateInputSchema` members; `strict()` everywhere.
- `DOMAIN_TOOL_NAMES` (compile-checked keyed `toolByName` map in `domain-subagents.ts`) must stay exhaustive over the new 11-name set.
- Result contract keeps a literal `operation` literal per tool (see scenario) so skills/doc teaching survives.
- `packages/data-integration` is not touched.

## Delivery slices

1. **Tool surface swap** — `op-schemas.ts` replaces `OperateInputSchema` with four flat schemas + the shared `shaped()` helper (stays local, unchanged); `kpi-tools.ts` replaces the union dispatch record with four tool records calling the same `dataLayer` verbs, each result carrying its literal `operation`; `UnknownReferenceError` routing factored so all four share it; `aggregate_reference`'s description carries the star pre-hint; `DOMAIN_TOOL_NAMES` + the keyed map in `domain-subagents.ts` updated (8 → 11); per-tool `.describe` carries ONE concrete Spanish example call (existing prompt conventions). Gate tests: `z.toJSONSchema` per tool — no top-level `oneOf`, string-encoded fields accepted. — verification: the gate group + repointed execution groups in `src/agents/tools/__tests__/kpi-tools.test.ts` (slice 2), `bun --filter=server run test`.
2. **Execution tests repointed + docs, skills, prompts, map-docs** — the EXISTING test groups in `kpi-tools.test.ts` are repointed onto the four new tools — this repointing IS the equivalence evidence, not "four new cases": the real-DuckDB engine-semantics group (~line 1195), the seed-collapse determinism test (~616–629), the stringified-args production-shape group (~970), the 11-operator real-fixture group, and the plot-tools production-string pin (~214) against plot-tools.ts:158's rewritten remedy. Docs: `skills/analysis/data-references/SKILL.md` + `plotting/SKILL.md` rewritten to teach the four flat tools with per-tool example calls; `prompts/subagent.md` updated; AGENTS.md (tool-surface map), docs/CONTEXT.md and docs/PROJECT.md where they name the tool; `skills-wiring.test.ts` and `agent-runtime.test.ts` pins repointed to the 11-name set.
   — verification: `grep -r operate_reference` under `apps/server/src`, `AGENTS.md` and `docs/` returns nothing outside accepted historical prose (thread history); the repointed groups pass over the REAL DuckDB fixture; full root `bun run test` green.

## Verification

- Profile: local-real
- Evidence: the gate group (schema-shape assertions), the repointed real-DuckDB engine-semantics + stringified-args + seed groups in `kpi-tools.test.ts`, plus the green root `bun run test`.
- Rationale: the failure to prevent lives at the static JSON-schema/langchain boundary and at tool `invoke`; both are exercisable offline, and the preserved real-DuckDB groups prove the data-layer semantics did not move.

## Out of scope

- Any change in `packages/data-integration` (schemas, binder, `formatLiteral` inlining).
- Model-specific repair (rewriting malformed tool calls, unwrap-if at the boundary).
- Any shim or migration for the resumed-old-checkpoint pending-tool-call failure mode (named above, accepted).
- Renaming/reshaping `read_reference`/`describe_reference`/`describe_database`.
- Prompt-size optimization beyond keeping the existing prompt files coherent (risk noted below).

## Module Map (illustrative, non-binding)

```
apps/server/src/agents/tools/
  op-schemas.ts            // replaces OperateInputSchema with:
                           //   FilterToolInputSchema      { referenceId, conditions: shaped(FilterConditionSchema.min(1)) }
                           //   AggregateToolInputSchema   { referenceId, groupBy?, aggregations: shaped(record), orderBy?, limit? }
                           //   JoinToolInputSchema        { referenceId, rightReferenceId, joinType?, on: shaped(array) }
                           //   SampleToolInputSchema      { referenceId, size?, method?, seed? }
                           // keeps shaped(), unwrapEncodedShape, vocabs; header rewritten (why: flat unions, oneOf gate)
  kpi-tools.ts             // drops the union dispatch tool; exports four Tool records
                           // filter/aggregate/join/sample → dataLayer.filter/aggregate/join/sample verbatim;
                           // result: { operation: "filter"|"aggregate"|"join"|"sample", reference, sample }
                           // shared UnknownReferenceError routing across all four; star-hint only on aggregate;
                           // descriptions carry one Spanish example each
  plot-tools.ts            // overCapError remedy string (line ~158) → names filter_reference / aggregate_reference
  domain-subagents.ts      // DOMAIN_TOOL_NAMES: + filter_reference, aggregate_reference, join_reference, sample_reference,
                           // − operate_reference (8 → 11); keyed toolByName map stays compile-checked against it
apps/server/src/agents/skills/analysis/
  data-references/SKILL.md // teaches the four flat tools, one Spanish example call each;
                           // keeps the {operation, reference, sample} result teaching verbatim
  plotting/SKILL.md        // drops its operate_reference mention
apps/server/src/agents/prompts/subagent.md
apps/server/src/persistence/__tests__/
  thread-peek.test.ts      // fixture text mentioning operate_reference
AGENTS.md · docs/CONTEXT.md · docs/PROJECT.md   // tool-surface mentions → four flat names
apps/server/src/agents/__tests__/
  skills-wiring.test.ts    // pins the 11-name per-domain surface
  agent-runtime.test.ts    // repoints any operate_reference scripted calls/fixtures
apps/server/src/agents/tools/__tests__/
  kpi-tools.test.ts        // gates + REPOINTED groups: real-DuckDB engine semantics (~1195),
                           // seed collapse (~616), stringified args (~970), 11-operator fixture
  plot-tools.test.ts       // remedy-string pin (~214) repointed
```

Risks to flag in implementation:

- **Prompt size**: 11 tools × schema + description grows the domain subagent's tool budget (~3 extra schemas + examples). Keep each example ONE call, terse; do not add prose sections.
- **`DOMAIN_TOOL_NAMES` is compile-checked**: the update fails loudly if any name is missed — that gate is the safety net, keep it exhaustive rather than re-spelling names locally.
- **Skill content consistency**: `data-references/SKILL.md` is the subagents' only taught vocabulary for these operations; stale cross-references to `operate_reference` there would re-teach the removed name.
- **Resumed-checkpoint failure mode** (named in the scenarios): a pending `operate_reference` tool_call on an old thread breaks that thread's resume with ToolNode's unknown-tool error — accepted, no shim; the honest cost of the no-repair directive.
