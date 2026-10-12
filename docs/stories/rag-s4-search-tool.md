# S4 — Domain subagents search the company context with one read-only `search_company_context` tool

- Status: Done (0dfe785)
- Series: RAG & agent finishing (slices 1–7; this card covers slice 4 only)
- Depends on: slice 3 (committed bb920b9 — `COMPANY_CONTEXT_COLLECTION`, the ingested corpus) and
  slice 2 (committed 9763389 — the conf-driven EF threaded into `openDataLayer`, which the tool
  **inherits** through the injected data layer: no builder call, no conf read, no env read here).

## Outcome

`apps/server/src/agents/tools/context-tools.ts` (new) provides **one** read-only tool,
`search_company_context`: a semantic search over the single `company-context` collection through the
injected data layer's `facade.search`, returning **compact text** (one line per hit:
`score | source | excerpt`, excerpts capped) — not structured objects, not a rebuilt formatter. The
tool reuses the surface's machinery (`KpiTool` record shape, `parseToolInput`, the `errors.ts`
repairable table, the `mapToolError` relay), so missing-infrastructure and the S1-decided
unknown-collection REJECTION arrive as named, repairable rows — never raw stacks. The domain
subagent surface becomes the KPI six **plus** this tool via a `DOMAIN_TOOL_NAMES` rebind and a keyed
registration map; the S3 story's AC 1 + Outcome are amended (they pin the SUBAGENT surface — wording
below), the S2 story's AC 11 is re-scoped to `makeKpiTools`' own surface (the pin that stays true),
and `KPI_TOOL_NAMES` / `makeKpiTools`' surface stay exactly six.

Non-goals: no orchestrator tool — the orchestrator delegates; adding tools to its `createDeepAgent`
is unpinned and out of scope (S5/S6 decide whether the redactor / report writer also carry this
tool); no `where`/`whereDocument` filter parameters (subagents have no chroma filter grammar — the
kernel passthrough stays package-internal); no EF, conf, collection-name, or data-integration
**runtime** change (zero new exports, zero new deps — the slice bends ONE committed constraint only
at **test-assertion strength**, scoped below in Delivery slice a); no AGENTS.md pass (S7's job,
noted below); no new module in `src/company-context.ts` (it stays CLI-side knowledge).

## Scenarios

- Given a subagent spec built by `buildDomainSubagentSpecs`, when its tools are enumerated, then they
  are exactly `list_kpis` (bound to its domain), the five shared KPI tools, **and**
  `search_company_context` — order pinned by `DOMAIN_TOOL_NAMES` = `[...KPI_TOOL_NAMES,
  "search_company_context"]`; both seam flags (`allowNativeSql`) still show the same seven (the
  native-SQL tool never reaches subagents, unchanged).
- Given the Memory-engine fixture with two ingested `.md` documents in `company-context`, when the
  tool is called with a matching query, then it returns compact lines `score | source | excerpt` —
  score and truncated content from `VectorSearchHit`, `source` = basename of the stamped
  `metadata.source` (unstamped chunks fall back to `hit.documentId`; see the empty/cold scenarios
  below) — and the call books nothing (search is read-only: no reference, no lineage record, no
  session needed).
- Given `nResults` unset, when the tool calls the facade, then it passes `5` explicitly (default
  pinned in the tool, so both engines see the identical value — engine defaults of 10 are never
  relied on); the schema refuses `<1`, `>10`, and non-integer.
- Given a query of only whitespace, when the tool validates its input, then it fails with a
  `ToolInputParsingError` naming the field (zod trim+min) — never dispatches an empty search.
- **Given a fresh clone where `db:docs:import` never ran, when any subagent searches, then BOTH
  engines' `OperationError: Unknown collection "company-context"` (S1's committed rejection parity)
  is mapped to ONE named repairable row naming the recovery**: `Company context is not imported.
  Ask the operator to run: bun run db:docs:import (stop the server first — DuckDB is
  single-writer).` — no stack, no chroma internals relayed. This is the sharp edge the card exists
  to pin: the rejection is the correct package behavior (a read must not silently create an empty
  collection); the TOOL owns turning it into repairable text.
- Given an existing-but-EMPTY collection (the reachable 0-hit state: `ingestDocuments`
  `ensureCollection`s BEFORE its empty-chunk `IngestionError` — facade.ts:617-621 — so a failed
  import can leave the collection with zero docs; or a fixture harness that calls `ensureCollection`
  directly), when the tool searches, then it returns a distinct, calm "no matches" line — emptiness
  (collection exists, zero documents) and unavailability (collection missing) are two states with two
  texts. On a POPULATED corpus a 0-hit search is impossible on both engines (memory scores and pushes
  every document — vector-store.ts:82-92; chroma returns the k nearest for any query), so there is no
  "nothing matched" line to confuse with it.
- Given a populated-corpus query whose every hit scores ~0 (memory parity makes this reachable and
  testable: a query sharing no tokens), when the tool renders, then it renders the zero-score lines
  as-is — `0.00 | source | excerpt` — with NO tool-authored threshold or "no strong match" note.
  Argued: a cutoff would silently mutate the facade's ordered result and invent engine semantics the
  two engines cannot share (memory token ratios vs chroma `1 − distance` are incomparable — the same
  claim the score rendering makes), and the model is ALREADY conditioned by the visible score; the
  excerpt cap keeps weak-evidence noise within budget. The line's leading `0.00` is the
  "weakest-evidence" signal; no prose editorializes beyond it.
- Given any other failure (chroma transport, an unkeyed error), when it is caught, then it is
  relayed VERBATIM through `mapToolError` — the table's no-paraphrase rule carries over unchanged.
- Given the tool's input schema, when it converts through `z.toJSONSchema`, then it emits
  `additionalProperties: false` — the schema is `.strict()` exactly like its six siblings
  (op-schemas.ts `.strict()` discipline); the converted-schema sweep in the runtime suite runs over
  the adapted seven with no Gemini-rejected keyword and the strict shape intact.

## Constraints

- **Module ownership — a new small factory, not a seventh tool inside `kpi-tools.ts`.**
  `context-tools.ts` exports `makeContextTools(dataLayer: DataLayer)` returning
  `{ searchCompanyContext: KpiTool<string> }` and imports the `KpiTool` type from `kpi-tools`,
  the error machinery from `errors.ts`, and **`COMPANY_CONTEXT_COLLECTION` from
  `src/company-context.ts`** — the cross-slices authority S3 wrote for exactly this consumer.
  Import direction stays acyclic and documented: agent surface → company-context (CLI-side,
  agent-free), never the reverse. `makeKpiTools`, `KpiTool[]`-shape rigor,
  `kpi-tools.test.ts:257-276`'s exactly-six pin, and `KPI_TOOL_NAMES` are all **untouched** — a
  document search is a different responsibility from the reference-native KPI surface, and the
  separation IS the amendment's payoff (S2's AC stays true of what it pinned).

- **`DOMAIN_TOOL_NAMES` rebind + a COMPILATION-CHECK that actually checks**:
  `export const DOMAIN_TOOL_NAMES = [...KPI_TOOL_NAMES, "search_company_context"] as const`
  (domain-subagents.ts:35). Today's positional records array (:89-96) is **untyped** and `asLangChainTool`
  returns `unknown` with `as SubAgent["tools"]` erasing the rest — an add/drop/duplicate compiles
  clean, so the file's OWN claims at :5, :8-9 ("a seventh (or a missing) tool is a type error") and :87
  ("compile-checked length") are already false. The slice replaces the positional array with a **keyed
  record mapped over the registry** — the tie that makes those claims TRUE:

  ```ts
  const toolByName = {
      get_kpi: shared.getKpi,
      describe_reference: shared.describeReference,
      read_reference: shared.readReference,
      operate_reference: shared.operateReference,
      describe_database: shared.describeDatabase,
      search_company_context: sharedContext.searchCompanyContext,
      // list_kpis is bound per subagent — the ONLY value that differs between domains:
      list_kpis: shared.makeListKpis(domain.id),
  } satisfies Record<DomainToolName, KpiTool<unknown>>; // DomainToolName = typeof DOMAIN_TOOL_NAMES[number]
  const records = DOMAIN_TOOL_NAMES.map((name) => toolByName[name]);
  ```

  `satisfies Record<DomainToolName, …>` enforces, at compile time, that every registry name is present
  (a missing name is a missing-property error) and no extra name exists (excess-key check on the
  literal — a typo'd name fails immediately); JSON objects cannot duplicate keys, and REGISTRY order
  is the records order (`DOMAIN_TOOL_NAMES.map`), so the pinned order IS the authority, not a second
  list beside it. The runtime name-order pin stays, now redundant-but-sound.

  **Exact prose rewrites so no stale comment ships**: domain-subagents.ts:5 → "the tools are the S2
  KPI surface plus the rag-s4 document-search tool, scoped by the registry rather than by filtering";
  :8-9 → "the toolByName map is compile-checked against `DOMAIN_TOOL_NAMES` — a missing or extra name
  is a type error"; :34 → "the SEVEN tool names a domain subagent must carry — `kpi-tools` names the
  six KPI tools, rag-s4 adds the seventh to the registry constant"; :87-88 (the "literal six"
  comment) → "the keyed record: compile-checked completeness against `DOMAIN_TOOL_NAMES` — `list_kpis`
  is the only per-domain value"; the runtime suite's label at agent-runtime.test.ts:158 ("AC 1
  (spec half): the literal six, in the exact order") → "AC 1 (spec half, as amended rag-s4): the six
  KPI tools plus the search tool, in the registry's own order", its test name at :159 updated likewise,
  the docstring prose at :10 and the :213/:258 comments. Plus ONE new explicit pin that the seventh
  name is present. No other literal-six hardcode exists in tests (verified by grep over
  `apps/server/src`).

- **Error-table discipline and the mapping ORDER (the load-bearing mechanics)**: the new repairable
  row is composed in `errors.ts` (`contextUnavailableError(collection)` — the table owns canonical
  strings, nothing outside it composes one). The tool classifies on the **RAW facade rejection BEFORE
  any relay**: `dataLayer.search` is called directly inside the tool's own try/catch — `mapToolError`
  never passes a plain `OperationError` through (it rewraps as `ToolSurfaceError`, errors.ts:137-145),
  so checking `instanceof OperationError` on a `withToolError`-relayed rejection is dead code; the
  keyed check MUST sit before the relay. Order: `parseToolInput` → raw `dataLayer.search` in a
  try/catch → catch keyed to the facade's exact message `Unknown collection "<collection>"`
  (`OperationError`, byte-identical template on both engines — chroma vector-engine.ts:180 and memory
  vector-store.ts:45; S1's committed rejection parity, chroma typed-pinned at
  documents-vector.test.ts:505-523) → on match, `throw contextUnavailableError(COMPANY_CONTEXT_COLLECTION)`;
  otherwise `throw mapToolError(error)` (the same single mapper `withToolError` uses — relay
  discipline identical, just explicit here so the classification can precede it). Everything non-matching
  relays verbatim. The message names the operator command, the sequencing caveat, and nothing about chroma.

- **Rendering budget**: `nResults` default 5 / max 10 (tool-level, schema-clamped);
  excerpt cap 240 chars (a 1000-char chunk is truncated with `…`) — "compact text" honors the
  series decision that there is NO result formatter to rebuild; the model aggregates prose from
  lines. Score is rendered `toFixed(2)` with **no cross-engine claim** (memory token-overlap and
  chroma `1 − normalized distance` are both in [0,1] but are NOT comparable promises).

- **Shared parse, one copy — exported, not copied**: the tool validates through `parseToolInput`
  (kpi-tools.ts:153, module-private today). A local copy would silently fork the one canonical
  parse→`ToolInputParsingError` composition (issue paths joined in one message), and this slice has
  no reason to fork it — `kpi-parameters.ts`'s helpers are already shared through the barrel. So
  kpi-tools exports `parseToolInput` (body unchanged) and `tools/index.ts` re-exports it; the barrel
  gains no AGENT-surface export — `parseToolInput` is machinery, not a tool name, and the
  exactly-six registry pins stay untouched (they pin names, not helpers).
- **The schema is `.strict()` like its six siblings** (op-schemas.ts's `strict()` everywhere): a
  plain `z.object` would convert without `additionalProperties: false` and the runtime suite's
  strict-shape sweep (a silent key-drop is S2's named failure mode) would catch the drift instead of
  preventing it.
- **Gates**: the new module is production `src` — G1 scans it (no `import.meta.` anywhere); no
  `new ConfigLoader` (G3's counter still counts one); no test imports `main.ts` (G2); no global
  reset (G4). No new dependency; Biome style (tabs, width 120, double quotes) even where
  enforcement is absent.

- **AGENTS.md's "six read-only reference-native KPI tools" prose is S7's**, not this slice's (the
  sentence is still true — it describes the KPI surface); the card notes the pending touch so the
  docs pass sweeps `subagent.md`'s framing too.

## Delivery slices

1. **This card IS series' slice 4**, in two steps:
   - a. **The tool + its suite** — `context-tools.ts`, the `errors.ts` row, the `parseToolInput`
     export + barrel re-export; verification: new `src/agents/tools/__tests__/context-tools.test.ts`
     offline (Memory engines over real facade + fixture ingestion; a fake injected `DataLayer` for
     the keyed-row pin — see Verification), gates green. **One deliberate bend of the
     no-package-change constraint, at TEST-assertion strength only**: the EXISTING S1
     chroma-stub test (documents-vector.test.ts:505-523) strengthens
     `rejects.toBeInstanceOf(OperationError)` to also assert the exact message template
     (`rejects.toThrow(/Unknown collection "absent"/)`) — the template both engines guarantee and the
     tool keys to. No runtime file, export, or dependency changes; the closed surface test passes
     unmodified; series S1 already authored this suite for exactly this twin (both-engines search
     parity), and one stronger assertion there is cheaper and more honest than leaving the chroma leg
     of the tool's key code-read-only.
   - b. **The registration + amendment** — the toolByName registry map, domain-subagents prose
     rewrites, `subagent.md`'s one-way line, runtime-suite prose/pin updates, the S3 AC 1 + Outcome
     and the S2 AC 11 amendments (wording below); verification: `bun --filter=server run test`
     (runtime suite green with the seven; kpi-tools suite untouched-green), root `bun run test` 4/4,
     `bun run check-types` (kpi-generator's allowlisted error remains the known early abort).

## Verification

- Profile: **local-real** (real `DataIntegration` facade over `MemoryVectorStore` +
  `MemoryStructuredStore` and real temp-fixture ingestion — the S3-verified seam; offline, no infra,
  no keys) plus **opt-in live** (operator-run: infra up, corpus imported — the S3 live run's 254
  chunks; `bun run start -- --ask "<policy question>"` answers using a search line; manual).
- Evidence:
  - New `context-tools.test.ts` (offline, no infra, no keys):
    - **The missing-collection pin is THREE-legged**: (1) real Memory engines — search before any
      ingest → the exact repairable row (this transitively pins the MEMORY engine's exact-message
      template through the keyed equality); (2) a **fake injected `DataLayer`** whose `search` throws
      `new OperationError('Unknown collection "company-context"')` — the tool-side key pinned
      INDEPENDENT of any engine (the fake is the fixtures seam, no new package export); (3) a second
      fake case throwing an UNRECOGNIZED `OperationError` message → NOT the repair row (relayed
      verbatim) — the key cuts both ways.
    - Compact-line rendering incl. excerpt truncation + basename source fallback to `documentId`;
      nResults default-5 pin; schema clamps (0, 11, 1.5) and `.strict()` rejection of an extra key;
      whitespace query → `ToolInputParsingError`.
    - **The empty-collection fixture**: either a harness `ensureCollection` call without ingest, or a
      deliberately-failed import (whitespace-only `.md` → `IngestionError` AFTER
      `ensureCollection`) leaving the collection at zero docs → the "no matches" line (distinct from
      the repair row).
    - **The zero-score pin** (memory parity): a query sharing no tokens with the fixture → lines
      rendered with `0.00` scores, uncut — the editorializing non-decision pinned as behavior.
    - Zero store effects (vector buckets unchanged after a search).
  - `packages/data-integration` — the S1 chroma-stub search test strengthened to the exact template
    (documents-vector.test.ts:505-523, test-only; both `bun --filter=data-integration run test:unit`
    and the root sweep stay green; the surface test's closed list untouched).
  - Runtime suite: prose/label updates + the new seventh-name pin; the seam-contrast test (:224-229)
    green at seven under both flags; converted-schema keyword sweep green over the adapted seven
    (strict shape + no Gemini-rejected keywords).
  - `kpi-tools.test.ts` byte-untouched and green (the separation pin, asserted by the run).
  - Gates G1–G4 green; root `bun run test` 4/4.
- Rationale: everything the slice owns — schema, rendering, error mapping, registration — is
  deterministic against the in-memory facade; the EF inheritance is S2's already-pinned seam and
  witnesses nothing new offline, so the live RAG ask is operator-run opt-in, matching S3's honesty
  budget.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| The search tool record | `apps/server/src/agents/tools/context-tools.ts` (new) | `makeContextTools(dataLayer: DataLayer): { searchCompanyContext: KpiTool<string> }` — one tool: name, description ("compact scored excerpts from imported internal docs; numbers go through the KPI tools"), zod `.strict()` schema `{ query: string trim/min(1)/max(500), nResults?: int 1..10 }`, `invoke` = parse → **raw `dataLayer.search` inside the tool's own classification-first try/catch** (see the keyed-classification row) → render compact lines (`score.toFixed(2) | source-basename | excerpt ≤ 240`). Read-only structural: the only facade call is `search` — never ingest/delete/probe. Imports the constant, never restates it | `kpi-tools` (`KpiTool` type), `errors.ts`, `company-context.ts` (`COMPANY_CONTEXT_COLLECTION`), `data-integration` (`OperationError`, `VectorSearchHit` types) | the new offline suite over Memory engines + real facade |
| The repairable row | `errors.ts` (one addition) | `contextUnavailableError(collection): ToolSurfaceError` — exact wording: `Company context is not imported. Ask the operator to run: bun run db:docs:import (stop the server first — DuckDB is single-writer).`; table discipline (nothing composes rows outside it) unchanged | tool-authored row pattern | pinned on BOTH the fake-DataLayer case (key + message, engine-independent) and the real-Memory missing-collection case |
| The keyed classification | inside `context-tools.ts`'s invoke | **raw-rejection-first order**: parse → `dataLayer.search` in the tool's own try/catch → catch keys `error instanceof OperationError && error.message === 'Unknown collection "<collection>"'` BEFORE any relay (mapToolError rewraps OperationError — errors.ts:137-145 — so a post-relay instanceof check is dead code) → match: `contextUnavailableError(...)`; no match: `throw mapToolError(error)` (relay discipline identical to `withToolError`, explicit so classification can precede it) | `OperationError` (barreled), `mapToolError` | the fake cases above (recognized / unrecognized) + the Memory case |
| The registration | `domain-subagents.ts` | `DOMAIN_TOOL_NAMES = [...KPI_TOOL_NAMES, "search_company_context"] as const`; the positional records array (:89-96) becomes the **keyed `toolByName` map mapped over `DOMAIN_TOOL_NAMES`** under `satisfies Record<DomainToolName, KpiTool<unknown>>` — compile-checked completeness + no-extra-names against the ONE authority (today's claims at :8-9/:87 are already false; this makes them true); REGISTRY order is the records order; `makeContextTools(dataLayer)` built ONCE beside `shared = makeKpiTools(...)` from the same injected layer (mirrors its injection); the listed prose rewrites (:5, :8-9, :34, :87-88 + runtime-test labels) ship in this slice | same `dataLayer` injection as S2 | runtime suite: seven-name pin + seam contrast at seven; `check-types` proves the satisfies tie |
| The barrel | `tools/index.ts` | re-exports `makeContextTools` + the new errors composer + **`parseToolInput`** (newly exported from kpi-tools, body unchanged — machinery, not a tool name; the exactly-six name pins are unaffected) | context-tools, kpi-tools, errors | tool suites import them; kpi-tools exactness tests stay green |
| The prompt line | `agents/prompts/subagent.md` | ONE line appended to rule 1 naming the tool and its purpose ("authoritative company policy/product/procedure knowledge, words not numbers — `search_company_context`") — the tool list is already model-visible via the tools param, so the line exists for ROUTING (the tool's need is not inferable from its name alone; the six are self-evident by the rules that cite them). Nothing else in the prompt changes; prompts-binding substitutes no new token | — | prompt-construction tests stay green (nothing pins the wording — checked) |
| The deliberate amendments | `docs/stories/agent-runtime-s3-orchestrator-and-subagents.md` (this card directs BOTH) + `docs/stories/agent-runtime-s2-kpi-tool-surface.md` AC 11 (re-scoped) | **S3 Outcome :16-17** rewritten to: "One `SubAgent` per domain carries the six S2 KPI tools plus the `search_company_context` document-search tool (the search tool is deliberately OUTSIDE the KPI registry contract; rag-s4)." — **S3 AC 1** rewritten to: "Offline end-to-end: one `task` call per relevant domain; each subagent received exactly `DOMAIN_TOOL_NAMES` — the six S2 KPI tools plus `search_company_context` (as amended by rag-s4), nothing else when `allowNativeSql=false`; `ask()` resolves to the scripted final answer." (the runtime test at agent-runtime.test.ts:158 carries this AC's label — its comment updated to the amended wording). **S2 AC 11** re-scoped PRECISELY to the surface it pins (which the slice does not touch): "`makeKpiTools` registers exactly the six KPI tool names above — nothing else when `allowNativeSql=false` (default); the native-SQL tool adds a seventh under `allowNativeSql=true`. Domain subagent composition is S3's AC (as amended by rag-s4)." — each story amended where IT is actually touched; S2's original "NOTHING else" wording stays true of `makeKpiTools` and is retired as a statement about the subagent surface, which S3's AC owns | runtime tests' prose | the runtime suite's updated labels + new pin; the S2 story's kpi-tools pins stay green |
| The data layer | **unchanged** | `facade.search(collection, query, { nResults? })` off the injected `DataIntegration`; both missing-collection `OperationError` rows and S1's rejection parity are read AS COMMITTED — zero package exports, zero behavior change; the ONE test-only bend is the exact-template assertion in the existing S1 chroma-stub search test (Delivery a); the conf-driven EF arrives by inheritance (no `buildEmbeddingFunction`, no `readConf` in this slice) | data-integration as-is | S1/S3 committed pins stay green; live ask opt-in |

### Illustrative shape

```ts
// apps/server/src/agents/tools/context-tools.ts (new — the whole tool in one factory)
import { z } from "zod";
import { OperationError } from "data-integration";
import type { DataLayer } from "../../data-access";
import { COMPANY_CONTEXT_COLLECTION } from "../../company-context"; // the S3 authority; acyclic
import { type KpiTool, parseToolInput } from "./kpi-tools"; // parseToolInput newly exported
import { contextUnavailableError, mapToolError } from "./errors";

const EXCERPT_CAP = 240;
export const SearchContextInputSchema = z
	.object({
		query: z.string().trim().min(1).max(500),
		nResults: z.number().int().min(1).max(10).optional(),
	})
	.strict(); // op-schemas discipline: converts with additionalProperties: false

export function makeContextTools(dataLayer: DataLayer): { searchCompanyContext: KpiTool<string> } {
	return {
		searchCompanyContext: {
			name: "search_company_context",
			description:
				"Search the company context corpus (imported internal docs: policies, products, procedures) " +
				"and return compact scored excerpts. For background knowledge in words — numeric answers go " +
				"through the KPI tools.",
			schema: SearchContextInputSchema,
			invoke: async (raw) => {
				const input = parseToolInput(SearchContextInputSchema, raw); // incl. trim/min(1)
				let result;
				try {
					// The RAW facade rejection is classified FIRST — mapToolError rewraps a plain
					// OperationError (errors.ts:137-145), so any check after the relay is dead code.
					// No withToolError here by design: the catch below IS the relay, preserving it.
					result = await dataLayer.search(COMPANY_CONTEXT_COLLECTION, input.query, { nResults: input.nResults ?? 5 });
				} catch (error) {
					// Keyed to BOTH engines' byte-identical template: this exact facade message is the
					// not-imported state; every other failure is relayed verbatim by the same single
					// mapper withToolError uses.
					if (error instanceof OperationError && error.message === `Unknown collection "${COMPANY_CONTEXT_COLLECTION}"`) {
						throw contextUnavailableError(COMPANY_CONTEXT_COLLECTION);
					}
					throw mapToolError(error);
				}
				if (result.hits.length === 0) {
					// Reachable ONLY on an existing-but-empty collection (failed import / fresh harness
					// ensureCollection): both engines return ≥1 hit on any populated corpus.
					return `No matches for '${input.query}' in the company-context corpus (it holds no documents).`;
				}
				return result.hits
					.map((hit) => `${hit.score.toFixed(2)} | ${sourceOf(hit)} | ${excerpt(hit.content)}`) // basename of
					.join("\n"); // metadata.source, fallback hit.documentId; excerpt = first 240 chars + '…'
					// NO threshold, NO weak-match note: the leading 0.00 is the weakest-evidence signal.
			},
		},
	};
}
```

```ts
// domain-subagents.ts — the registration change: the registry is the ONE authority, and the
// tie is real compile-time completeness (today's positional array checks nothing).
export const DOMAIN_TOOL_NAMES = [...KPI_TOOL_NAMES, "search_company_context"] as const;
// inside buildDomainSubagentSpecs:
const shared = makeKpiTools(configLoader, dataLayer, options);
const sharedContext = makeContextTools(dataLayer);
const toolByName = {
	get_kpi: shared.getKpi,
	describe_reference: shared.describeReference,
	read_reference: shared.readReference,
	operate_reference: shared.operateReference,
	describe_database: shared.describeDatabase,
	search_company_context: sharedContext.searchCompanyContext,
	list_kpis: shared.makeListKpis(domain.id), // the only per-domain value
} satisfies Record<DomainToolName, KpiTool<unknown>>; // DomainToolName = (typeof DOMAIN_TOOL_NAMES)[number]
// — missing key: missing-property error; extra/typo'd key: excess-property error; REGISTRY order is
//    the records order, so the pinned order IS the authority, not a second list beside it.
const records = DOMAIN_TOOL_NAMES.map((name) => toolByName[name]);
```

### Design constraints

- One new factory, one new error row, one rebind (+ the keyed record tie), one prompt line, one
  export (`parseToolInput`) — the slice's whole surface.
- The missing-collection mapping is keyed to the facade's exact template and pinned THREE ways
  (fake-DataLayer key/memory transitively/chroma package assertion): the coupling fails at test time
  on ALL legs but the chroma leg's template itself rides the package suite's strengthened assertion,
  not the tool suite (Risks).
- No `session()` plumbing: search books nothing (no reference, no lineage) — the KPI tools' session
  need was operation provenance, which a read-only search has none of.

### Alternatives considered

- **A seventh tool inside `kpi-tools.ts`** (`makeKpiTools` gains it, `KPI_TOOL_NAMES` grows):
  rejected — the KPI-tool name registry is a package-of-surface contract, the rankest thing to
  change; `kpi-tools.test.ts`'s exactness pins would all loosen; and a doc search has none of the
  loader/session/tag machinery `makeKpiTools` exists to share. A separate factory keeps every
  S2 pin truthful, which is what makes the amendment small instead of erosive.
- **`makeSearchTool` inside `src/company-context.ts`**: rejected — that module is the CLI-side,
  agent-free knowledge block (its own docstring says the import direction runs the other way); a
  `KpiTool` record there couples the corpus module to the agents layer for no shared fact beyond
  the constant this factory already imports.
- **Facade returns empty on unknown collection** (kill the rejection here instead of mapping it):
  rejected — S1 deliberately committed REJECT parity on both engines (a read must not silently
  create an empty collection); a silent `[]` would make "not imported" indistinguishable from "no
  matches" — exactly the state the repair row exists to name.
- **Structured `{ hits: [...] }` return instead of compact text**: rejected — the series deleted
  the 7-format formatter by decision; the subagent reads samples and aggregates prose, and a model
  cannot score-compare inside JSON it must re-digest line by line anyway.
- **`where`/`whereDocument` passthrough parameters**: rejected — they'd surface chroma filter
  grammar to subagents with no doc-grounded way to use it; the kernel option stays package-internal
  until a caller earns it.
- **A local copy of the input-parse composition**: rejected — fork melody: `{fields, paths}` joining
  into `ToolInputParsingError` is one canonical behavior in `kpi-tools.ts`; a context-tools-local copy
  drifts the first time either side changes. Exporting `parseToolInput` (machinery, not a tool name)
  shares it without touching any name-registry pin.
- **A score threshold / "no strong match" note for weak evidence**: rejected — a tool-authored cutoff
  silently mutates the facade's ordered result and invents cross-engine semantics the two scores do
  not share (see the zero-score Scenario and Risk); the model already sees the `0.00` signal.
- **Keyed catch AFTER a `withToolError` relay**: rejected outright as unreachable — `mapToolError`
  rewraps every plain `OperationError` (errors.ts:137-145), so `instanceof` never matches post-relay;
  the raw-rejection-first order is the only live spot for the classification (Constraints).
- **Orchestrator also gets the tool**: non-goal by handoff — the orchestrator delegates (that
  surface is unpinned); the redactor/report-writer question is S5/S6 scope.

## Risks

- **The row is coupled to the facade's exact `Unknown collection "<name>"` message** — keyed string
  equality instead of a typed sentinel, which would widen the kernel error taxonomy this card does
  not own. The per-leg pinning honesty and mitigation are the dedicated Risk below; this bullet records the DECISION (string key over a taxonomy change).
- **Score semantics are engine-relative** (token overlap vs centrality of `1 − distance`): the tool
  promises order and a non-negative score, nothing comparable across engines — stated in the
  description is impossible, stated HERE so nobody adds a binding promise later.
- **A cold clone answers every search with the repair row** until an operator imports: deliberate
  and consistent with the series (S1's rejection, S3's opt-in import); the prompt line gives the
  model nothing better to do with it than say so — no invention.
- **The prompt line is a routing hint, not a guarantee** — model judgment decides when to search;
  S7's docs pass may extend the guidance, and none of this slice's tests depend on the wording.
- **Excerpt truncation can split matched passages mid-sentence** (240 chars from the start of a
  1000-char chunk): accepted — chunks are paragraph-shaped (S3 defaults), so cuts land roughly at
  prose boundaries; raising the cap is one constant.
- **The keyed-catch / package-template coupling, stated honestly per leg**: the MEMORY leg's exact
  template is pinned transitively (the tool suite's real-Memory missing-collection case can only pass
  when the keyed equality matches), and the TOOL-side key is pinned engine-independently against a
  fake `DataLayer` throwing the exact `OperationError`. The CHROMA leg's template is pinned by the
  ONE strengthened assertion in the package's existing stub-client test (documents-vector.test.ts:
  505-523, test-only — the slice's single, scoped bend of the no-package-change constraint) — an
  assertion-strength change, not a runtime/surface change; and it remains one level of indirection
  weaker than the tool-side pin (the package suite asserts the template; the tool suite asserts the
  KEY). If the package ever rewords the template, the strengthened assertion breaks the data-integration
  run loudly. A never-imported chroma ASK (drop the collection, run `--ask`, expect the repair row)
  is a cheap OPTIONAL live cross-check on top; not required evidence.
- **Weak evidence is rendered, never cut**: a populated-corpus query whose hits all score ~0 produce
  `0.00`-scored excerpts fed to the model as-is — argued in Scenario (no tool-authored threshold: the
  two engines' scores are incomparable, a cutoff is invented semantics, and the visible score already
  conditions the model); recorded here so nobody "fixes" it with a threshold later without reopening
  the decision.

## Out of scope

- Orchestrator, redactor (`skills`, S5), report writer (S6), AGENTS.md + docs pass (S7).
- `where`/`whereDocument` filters; metadata reranking; hybrid search; any data-integration RUNTIME change (the single TEST-assertion strengthening is Delivery-a scoped).
- The conf's `embeddings:` section (already inherited via S2's threading — nothing re-read here).
