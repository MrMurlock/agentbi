# S2 — conf.yaml decides the embeddings; one app-side builder hands the EF to the data layer

- Status: Done (9763389)
- Series: RAG & agent finishing (slices 1–7; this card covers slice 2 only)
- Depends on: slice 1 (committed 3c38eac) — the EF seams it builds on were untouched by it.

## Outcome

An **optional `embeddings:` section in `conf.yaml`** (`{ provider: "ollama", model: string }`)
orders the data layer's embeddings: `packages/config` stops silently stripping the section
(today any such key is parse-and-drop — verified), and the app builds **one** `EmbeddingFunction`
from it and hands it to `DataIntegration` through the seam that already exists
(`DataIntegrationOptions.embeddingFunction`, facade.ts:55-66/158-160). Unconfigured, today's
behavior is preserved bit-for-bit: `openDataLayer` passes `undefined` and chroma falls back to
its own `DefaultEmbeddingFunction` (ONNX MiniLM, ~86 MB first download). The ollama transport
lives app-side (`@langchain/ollama`, already in the server's tree); `packages/data-integration`
sees **zero changes**. The `.example_env` RAG section is corrected to what the code reads
(`CHROMA_TLS`, not `CHROMA_DATABASE`/`CHROMA_SSL`). This slice also widens `packages/config`'s
barrel with **`readConf(root)`** — the loader's own reader, already module-level
(config-loader.ts:161) — so a separate CLI process (slice 3) obtains `ConfDefinition` without
constructing a second `ConfigLoader`, which would go G3-red (the counter walks ALL of
`apps/server/src` outside `__tests__`, `scripts/` included — verified). The consistency
invariant this slice is built to keep: slice 4's query-time EF is the one `main` threaded
(no separate call needed), slice 3's ingest-time EF is the same builder fed by `readConf` of
the SAME `resolvePaths()` root — one builder, one conf read, one vectormath.

Non-goal: no import CLI, no `search_company_context` tool, no `embedding_model` chunk metadata
(see Alternatives for where stamping lands and why), no operator `.env` edits (only the template),
no data-integration change — the package boundary (no LLM/conf knowledge there) is untouched, and
the conf schema authority stays in `packages/config`, not restated app-side.

## Scenarios

- Given `conf.yaml` carrying `embeddings: {provider: "ollama", model: "embeddinggemma-2"}`,
  when `getConf()` runs, then the section is parsed and returned — today's silent strip
  (plain `z.object`, verified) is dead, and a conf fixture with the section pins that.
- Given a conf whose `embeddings.provider` is not in the allowed embedding providers,
  when `getConf()` runs, then it throws naming the section and the allowed value — an authoring
  typo cannot dress up as "unconfigured" and slip into the 86 MB default.
- Given a **malformed** `conf.yaml`, then it fails in `main` at `buildEmbeddingFunction
  (configLoader.getConf())` **before** the data layer opens, with the loader's own message naming
  the file ("Invalid conf file '<path>': …") — boot's root-named wrap never runs for this case in
  production (this slice's ordering bypasses it); that wrap survives only as the direct-boot test
  contract, and the card says so rather than claiming it as a runtime guard. The **missing-conf**
  path is the other shape: `getConf()` returns `null`, the builder is null-safe, the layer opens
  unconfigured, and boot's missing-conf throw fires as today.
- Given a separate process (slice 3's CLI spawned like `import-ops-data.ts`), when it needs
  `ConfDefinition`, then it calls **`readConf(paths.root)`** exported from `packages/config`'s
  barrel — the loader's own module-level reader — and NEVER constructs a `ConfigLoader`: a
  second `new ConfigLoader` under `apps/server/src` goes G3-red (the counter walks all of `src`
  outside `__tests__`, `scripts/` included), and `main.ts` is unimportable by design (G2).
- Given no `conf.yaml`, or one without the section, when the builder runs, then it returns
  `undefined` and `openDataLayer` opens the layer exactly as today — the chroma default EF
  fallback at `initialize()` is preserved untouched (the opt-in round-trip keeps exercising it).
- Given the configured EF, when `generate(texts: string[])` is called, then it is chroma's exact
  contract: batch texts in, one vector per text out (`number[][]`) — a single `POST {model,
  input: texts}` to the ollama host (default `http://localhost:11434` via the lib's own
  `OLLAMA_BASE_URL` mechanism), ollama 3.5-style client-side embedding for both add and query —
  **and the returned count is the caller's count**: `vectors.length === texts.length` or a named
  throw and no vectors pass through. Nothing downstream enforces this — chromadb validates
  length ONLY on the query path (`length !== 1`) while the add path pairs ids↔vectors
  positionally with no comparison, so a short or reordered server response would silently
  misalign vectors against chunk ids (undetectable ingest corruption). The check lives in the
  one seam this slice owns.
- Given ollama down, the model not pulled, or any transport failure, when `generate` runs,
  then it **rejects loudly naming the model and the host** (cause preserved) — never an empty
  array or a bare wrapped message. Construction time contacts nothing (chat-model's offline
  construction is the precedent), so loudness lives at first generate; there is no in-code
  fallback to another provider — the conf names the transport or the default applies.
- Given a unit test with no ollama and no chroma running, then the builder is fully testable
  through an **injected `fetch`** (assert the request's model/host, map a fake failure) and an
  injected `maxRetries` (production pins **1**; tests zero it), and `openDataLayer` construction
  contacts nothing as today (the existsSync-probe test stays green).
- Given the whole root run, then all gates stay green: G3 still counts exactly **one**
  `new ConfigLoader` call site (the single site **moves** from `realDeps` to `main.ts` — see
  Module Map) and one `publish`; G1 sees no `import.meta.` anywhere (the default host is a
  literal; `resolvePaths()`'s cwd pattern is untouched).
- Given `apps/server/.example_env`, then its `### RAG ###` section lists exactly what
  `data-integration` reads — `CHROMA_HOST` / `CHROMA_PORT` / `CHROMA_TLS` — and the dead
  `CHROMA_DATABASE` / `CHROMA_SSL` lines are gone (config reads `CHROMA_TLS` only,
  v2/config/index.ts:45-47).

## Constraints

- `packages/config`: the schema change is **additive only** — `ConfDefinitionSchema` gains the
  optional `embeddings` object with a named provider enum (`EMBEDDING_PROVIDERS`, mirroring the
  `LLM_PROVIDERS` precedent but separate: embedding-capable providers ≠ LLM providers). The
  barrel widens by **one value**: `readConf(root: string): ConfDefinition | null` — a standalone
  export of the loader's ALREADY module-level reader (config-loader.ts:161, shared by
  `getConf()` and `readConfig()`), so aux processes get the SAME conf authority with **zero
  ConfigLoader constructions**. It exists because a slice-3 CLI is a separate process: `main.ts`
  is unimportable by design (G2), `getConf()`'s only production caller is boot, and a second
  `new ConfigLoader` in `apps/server/src` is G3-red (the gate's counter walks `walk(SRC_ROOT)`
  excluding only `__tests__` — verified; the competing one-per-process *intent* is preserved,
  not abandoned: constructions stay one per process — the CLI constructs none). `readConf` never
  "constructs" anything, so it cannot trip the PACKAGE-LOCAL gate; `packages/config` knows
  nothing of G3 anyway, which is the point of putting the seam there. `ConfDefinitionSchema`
  itself stays un-barreled (correction to the series brief: it **is** exported as a value from
  kpi.schema.ts:328 — what is missing is only the index.ts re-export, and no consumer needs it:
  nothing app-side validates a *proposed* conf). The existing conf fixtures and the
  `VALID_CONF`/`toEqual` pins pass unmodified — the section is absent in all of them.
- **Retry budget is pinned, not defaulted.** `OllamaEmbeddings` → `Embeddings` → `AsyncCaller`
  defaults `maxRetries ?? 6` (async_caller.js:182) with p-retry's own minTimeout 1000 / factor 2
  and **no status filtering** (a 404 "model not found" retries 6×) — the default budget is
  ~63–126 s of unconditional backoff per failed call, which would stall a production generate
  1–2 min before the loud rejection and blow bun's 5 s test timeout on a fake failure. The
  builder passes `maxRetries: 1` explicitly (bounded worst case: one retry after ~1 s randomize
  — a small honest buffer for an ollama blip, never a silent success, and never minutes), and
  the inject seam zeroes it in tests.
- `packages/data-integration`: **no change of any kind** — the EF seam pre-exists, its surface
  test is unmodified, and the EF **type** arrives app-side by importing it from `chromadb`
  (already a server dependency): `data-integration` merely re-exports that same symbol from
  `engines/chroma`, so the chromadb import is the same type authority, not a second one, and it
  avoids a fragile `./*` subpath import.
- G-gates: the single `new ConfigLoader` occurrence moves from `realDeps` (boot.ts:531) into
  `main.ts` so the conf read can precede `openDataLayer()`; `realDeps` gains it as a parameter.
  `openDataLayer` stays before `boot` (the data layer is open when boot starts; the **missing/
  null conf** path still reaches boot's guard verbatim — it re-reads `getConf()`, fresh read,
  and throws "conf.yaml is missing" after an unconfigured layer open, which is harmless: the
  builder is null-conf-safe). The **malformed** path does NOT reach that wrap: `getConf()`
  throws at the builder call in `main`, naming the file; boot's malformed wrap therefore becomes
  what it factually is under this ordering — the **direct-boot test's** contract, not a
  production behavior. The card claims no guard its ordering bypasses.
- No host/endpoint in `conf.yaml` — the user requirement is identity from conf, not env; the
  endpoint is infra and stays where `CHROMA_HOST` is: the lib's `localhost:11434` default plus
  its own `OLLAMA_BASE_URL` override. This slice does not advertise that env in the templates.
- Model availability (`ollama pull embeddinggemma-2` on the compose ollama) is an **operator
  step, not code**; `conf.example.yaml` says so. Biome style (tabs, width 120, double quotes).
- Out of scope (stays out): CLI, tool, metadata stamping, `reports:`, any report/prompt work.

## Delivery slices

1. **This card IS the series' slice 2**, in two independently observable steps:
   - a. **The authority**: `packages/config` schema + `readConf` barrel export + the
     `apps/server/src/embeddings.ts` builder —
     verification: `bun --filter=config run test` (the conf group's new cases +
     a `readConf(root)` acceptance case) +
     `bun --filter=server run test src/__tests__/embeddings.test.ts` (fake fetch, injected
     `maxRetries: 0`, count-mismatch case). Zero callers by design until step b — no wiring yet.
   - b. **The threading**: `main.ts`/`data-access.ts` wiring + `realDeps` param + the template
     fixes — verification: `bun --filter=server run test` (all suites + gates green),
     `bun run test` at the root (4/4), and green `bun run check-types` (it reaches the server
     since slice 1, and the signature moves through it).

## Verification

- Profile: **local-fake** (offline unit tests over an injected `fetch` — no ollama, no chroma,
  no HF download anywhere in the standard runs) plus **opt-in live** (real ollama + real chroma,
  probe-first, exactly the slice-1 pattern).
- Evidence:
  - `bun --filter=config run test` — the conf group gains: accept-section, reject-unknown-provider
    (named message through `getConf()`'s path), a `readConf(root)` case asserting it reads the
    same file with the SAME messages as `getConf()` (one authority, and the slice-3 seam is
    testable before its consumer exists), and the existing fixtures proving absence is still
    valid.
  - `bun --filter=server run test` — new `src/__tests__/embeddings.test.ts`: null/absent-conf →
    `undefined`; configured → EF whose `generate` hits the faked transport with `{model, input}`
    and returns per-text vectors; fake failure → rejection naming model + host, **with injected
    `maxRetries: 0`, completing in milliseconds** (the default budget of 6 retries would deny
    this test its 5 s bun timeout — which is exactly why the budget is a constructor parameter
    and a fixture, see Risk below); **count mismatch** (fake returns one fewer vector) → named
    throw, never a partial pass-through; all **offline**. The existing suites stay green
    verbatim: `data-access.test.ts` (construction contacts nothing), `boot.test.ts` (does not
    use `realDeps` — verified), `chat-model.test.ts` (construction offline — the builder follows
    its precedent), tools suites (Memory engines), and the five gate cases.
  - `bun run test` (root, 4/4) and `bun run check-types` (root) green — the latter proves the
    `realDeps` signature change and the `openDataLayer` parameter compile through, and that the
    `readConf` export resolves.
  - Opt-in live (compose up, ollama has an NVIDIA GPU, model pulled): a probe-first file
    (`src/__tests__/embeddings.integration.test.ts`) — `GET http://localhost:11434/api/tags`
    with a short timeout, **bail when down** (so root `bun run test` never requires ollama),
    and when up (and the conf-named model is in the tags — bail otherwise), one real
    `generate(["hn", "ingreso bruto"])` asserting same-dimension, non-identical vectors **and
    `vectors.length === texts.length`** — the N-for-N invariant proven against the real server,
    not just the fake.
- Rationale: the builder's *logic* (conf shape, section map, loud error naming, exact chroma
  contract) is provable without the GPU; only the wire format against the real ollama needs
  infra, and opt-in keeps the 520-test root sweep infra-free. A deterministic EF injection
  (slice 1's pattern) covers all non-embedding behavior, so nothing else in the run depends on
  the model.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| The conf's embeddings shape | `packages/config/src/kpi.schema.ts` | `ConfDefinitionSchema` gains optional `embeddings: {provider: ZodEnum, model: ZodString.min(1)}`; module-level `EMBEDDING_PROVIDERS = ["ollama"] as const` (NOT barreled, NOT `LLM_PROVIDERS`); section presence is what makes the key parse instead of silently strip | zod (schema-only change) | config-loader conf group: accept / reject-unknown-provider / absence-pins |
| The conf's aux-process read | `packages/config/src/index.ts` (barrel) + `config-loader.ts` | NEW export `readConf(root: string): ConfDefinition | null` — the class's `getConf()` already delegates to this module-level `readConf`, so the export shares ONE implementation (one message, one same zod path); slices a CLI's conf read from loader CONSTRUCTION, whose count the app gate owns and aux processes cannot spend. Zero `ConfigLoader` constructions happen here | — (function exists at config-loader.ts:161; the export is a re-surface) | config.conf group: `readConf(root)` equals `getConf()` on accept and on the malformed message |
| The one embedding builder | `apps/server/src/embeddings.ts` (new) | `buildEmbeddingFunction(conf: ConfDefinition \| null, inject?): EmbeddingFunction \| undefined` — null-conf-safe, section-absent → `undefined`; otherwise an `OllamaEmbeddings` (**constructor `maxRetries: 1`**, tests inject 0) wrapped as exactly chroma's `{generate(texts): Promise<number[][]>}` (`generate` → `embedDocuments`); the wrap **asserts `vectors.length === texts.length`** — neither engine checks width (chroma validates length only `!== 1` on the query path; the add path is positional with no comparison) so a short/extra response throws naming the model and both counts, and never a partial/pass-through vector set; transport failure rethrows **naming `model` + `baseUrl`** (cause preserved); injectable `fetch` + `maxRetries` are the test seams | `@langchain/ollama` (existing dep), `import type {EmbeddingFunction} from "chromadb"`, `type ConfDefinition from "config"` | embeddings.test (fake fetch, offline): loud failure in ms @ `maxRetries: 0`, count-mismatch case; opt-in probe-first integration asserts the count on the real wire |
| Data-layer threading | `src/data-access.ts` `openDataLayer` | gains optional second param `embeddingFunction?: EmbeddingFunction`, passed straight into `DataIntegration`'s options — a pass-through with **zero ollama/conf knowledge**; unconfigured stays byte-identical today | `data-integration` (seam pre-exists, facade.ts:55-66) | data-access.test: construction contacts nothing, with and without the EF |
| Composition order + the single loader | `src/main.ts` + `realDeps` in `src/boot.ts` | the ONE `new ConfigLoader(paths.root)` site moves from `realDeps` into `main.ts` (before `openDataLayer`); `realDeps(paths, dataLayer, configLoader)` gains the loader; `main` does `buildEmbeddingFunction(configLoader.getConf())` → EF → `openDataLayer(...)`, then `boot(...)` **unchanged** (it re-reads via the same loader instance, fresh read). **Malformed conf fails HERE, unwrapped** — the loader's message names the file; boot's wrap stays the direct-boot test's contract; the NULL path still reaches boot's missing-conf throw as today — G3's occurrence count stays exactly one | `config` | gates.test G3 (one occurrence, count-based; walker excludes only `__tests__`), boot.test (unaffected — realDeps is main-only), check-types |
| Fallback preservation (by omission) | chroma engine (unowned, unmodified) | undefined EF → `DefaultEmbeddingFunction` at `initialize()` — this slice adds no code here and touches no pin | `@chroma-core/default-embed` | embeddings.test undefined case + existing opt-in round-trip |
| Template truth | `apps/server/.example_env` + `config.example/conf.example.yaml` | RAG section = `CHROMA_HOST`/`CHROMA_PORT`/`CHROMA_TLS` (DATABASE/SSL deleted); conf.example documents the optional section with provider/model semantics, the pull step, and the default-fallback note | — | review against v2/config/index.ts:45-47 |

### Illustrative shape

```ts
// packages/config/src/kpi.schema.ts (module-level, like LLM_PROVIDERS — NOT barreled)
export const EMBEDDING_PROVIDERS = ["ollama"] as const;

// …inside ConfDefinitionSchema's z.object:
// 	embeddings: z.object({
// 		provider: z.enum(EMBEDDING_PROVIDERS), // unknown provider rejects from getConf()
// 		model: z.string().min(1),
// 	}).optional()

// apps/server/src/embeddings.ts
import { OllamaEmbeddings } from "@langchain/ollama";
import type { EmbeddingFunction } from "chromadb";
import type { ConfDefinition } from "config";

/**
 * The one conf-built EF. SLICE 4 does not call this — it inherits the EF main
 * already threaded (query-time embedding flows through the engine). SLICE 3's
 * CLI calls it with `readConf(paths.root)` of the SAME conf root, so ingest-time
 * and query-time embeddings come from the same function or search is garbage.
 * Construction contacts nothing.
 */
export function buildEmbeddingFunction(
	conf: ConfDefinition | null,
	inject?: { fetch?: typeof fetch; maxRetries?: number },
): EmbeddingFunction | undefined {
	const section = conf?.embeddings;
	if (!section) {
		return undefined; // chroma's DefaultEmbeddingFunction fallback applies, exactly as today
	}
	const embedder = new OllamaEmbeddings({
		model: section.model,
		// PINNED, not defaulted: AsyncCaller defaults maxRetries ?? 6 over a
		// 1000ms×factor-2 backoff with no status filtering, i.e. 1–2 minutes of
		// stall before the loud failure (and a test red by timeout). One bounded
		// retry honors a transient blip; tests inject 0.
		maxRetries: inject?.maxRetries ?? 1,
		fetch: inject?.fetch,
	});
	return {
		generate: async (texts: string[]) => {
			try {
				const vectors = await embedder.embedDocuments(texts);
				// The N-for-N invariant, owned HERE because neither engine checks it:
				// chromadb validates vector count ONLY on the query path (length !== 1),
				// and the add path pairs ids with vectors positionally for any width —
				// a short server response would misalign vectors against chunk ids
				// silently (undetectable ingest/query corruption).
				if (vectors.length !== texts.length) {
					throw new Error(
						`Embedding count mismatch for model '${section.model}': ` +
							`${vectors.length} vectors for ${texts.length} texts — refusing to ` +
							"pair them against chunk ids; is ollama corrupting the response?",
					);
				}
				return vectors;
			} catch (cause) {
				if (cause instanceof Error && cause.message.startsWith("Embedding count mismatch")) {
					throw cause;
				}
				throw new Error(
					`Embedding failed for model '${section.model}' at '${embedder.baseUrl}' — ` +
						"is ollama running, and is the model pulled? (conf.yaml embeddings section)",
					{ cause },
				);
			}
		},
	};
}

// apps/server/src/data-access.ts
export async function openDataLayer(
	config: ConfigOverrides,
	embeddingFunction?: EmbeddingFunction,
): Promise<DataLayer> {
	return new DataIntegration({ config, strictEngines: STRICT_ENGINES, embeddingFunction });
}

// apps/server/src/main.ts — order is load-bearing
const paths = resolvePaths();
const configLoader = new ConfigLoader(paths.root); // the single G3 site, moved here from realDeps
const dataLayer = await openDataLayer(
	{ structured: { databasePath: paths.dataFile } },
	buildEmbeddingFunction(configLoader.getConf()),
);
const result = await boot(realDeps(paths, dataLayer, configLoader), { paths, /* flags */ });

// Slice 3's CLI is a SEPARATE process (main unimportable, G2) and must add no
// `new ConfigLoader` (G3's counter walks all of src outside __tests__ — scripts/
// included). Its conf read is `readConf(paths.root)` — exported from the
// config barrel, the same reader `getConf()` delegates to — feeding the SAME
// builder: one builder, one conf read, one vector identity.
```

### Design constraints

- Coordination hidden from callers: the ollama↔chroma translation (batch contract, the N-for-N
  invariant, error naming, retry budget, host default) lives inside the builder; no slice 3/4
  caller wraps a transport call, reads an endpoint, or re-checks counts.
- Responsibilities deliberately separated: conf authority in `packages/config` (the one schema,
  which is the package's whole point); ollama transport app-side (data-integration learns
  nothing new); threading apolitic in `data-access` (a pass-through, not a decision-maker); the
  ConfigLoader move is a composition decision owned by `main.ts` only.
- Public surface justified by: **one new export in `packages/config`** — `readConf`, the
  already-module-level reader re-surfaced so an aux process gets the SAME conf authority
  without spending a `new ConfigLoader` construction the app gate owns (index.ts's closed-
  surface comment gains the count) — and **zero changes** in `data-integration` — its suite
  passes unmodified.
- Existing capabilities evaluated: the `DataIntegrationOptions.embeddingFunction` seam
  (facade.ts:55-66) — an adapter, not a capability build; `OllamaEmbeddings` in the already
  installed `@langchain/ollama@1.3.0` (verified `dist/embeddings.d.ts`: injectable `fetch`,
  `OLLAMA_BASE_URL` default, `embedDocuments(texts): Promise<number[][]>` matching the port —
  and, per the count-mismatch finding, its response passes through UNVALIDATED, so the length
  check had to be added at the seam); the module-level `readConf` in config-loader.ts:161
  (extraction-free export); the chroma default-EF fallback at `vector-engine.ts:80`.

### Alternatives considered

- **Raw `fetch` to `/api/embeddings` instead of `@langchain/ollama`**: rejected — zero-dep but a
  reimplementation of batching/retry/env-defaulting, and its seam (a hand-rolling fetch inside
  the builder) is what the library already offers as a constructor parameter. Decision: the
  library, which also uses the modern batched `/api/embed` endpoint, not the single-text legacy
  one.
- **`openDataLayer` reads the conf itself** (new optional loader/conf param): rejected — it
  would make `data-access` know yaml semantics and G3 still demands the loader exist before;
  the builder-resolves-at-composition shape keeps `data-access` a pass-through.
- **`boot` builds the EF after reading conf**: rejected — the data layer is open before boot by
  design (deps are required, no defaults), so threading post-boot means reopening or a second
  construction site.
- **Endpoint/host in `conf.yaml`**: rejected — the requirement covers identity (provider/model);
  endpoints are infra (the `CHROMA_HOST` precedent). The lib's `OLLAMA_BASE_URL` remains its
  own untouched mechanism; this slice neither advertises nor reads it.
- **`embedding_model` chunk metadata stamped here**: rejected — stamping is **ingest-side
  caller metadata**, and threading a model label through the facade/engine would be a
  data-integration change this slice's boundary forbids plus a second authority on EF identity.
  Cohesion puts it in **slice 3's CLI**, which passes `options.metadata.embedding_model`
  (the pipeline stamps only `source` authoritatively, so caller metadata rides). This slice's
  one-builder guarantee is exactly what makes that stamp honest; the card hands that
  responsibility to slice 3 explicitly so it is not reinvented there.
- (CHALLENGER-CONFIRMED): **stamping stays out** and the `.example_env` fix stays
  template-only — both hold under the revised seams; no counter-argument survived.
- **Required embeddings section / host reading from a new conf field**: rejected — a required
  section would force a default download break on every fresh clone that omits it for good
  reason, and endpoints are infra (the `CHROMA_HOST` precedent; the lib's `OLLAMA_BASE_URL`
  remains its own mechanism this slice neither advertises nor reads).
- **Exporting `ConfDefinitionSchema` and `EMBEDDING_PROVIDERS` from the barrel**: rejected —
  nothing enumerates the providers or validates a *proposed* conf; `readConf` alone carries the
  conf authority an aux process needs, so the barrel widens by exactly one value, not two.
- **Slice-3 CLI constructs its own `ConfigLoader`** (the import CLI pattern reaching for the
  loader): rejected — G3-red by fact (the occurrence counter walks `walk(SRC_ROOT)` excluding
  ONLY `__tests__`; `scripts/` is counted) and the gate's sanctions on import.meta (G1) plus
  main.ts's unimportable entry shape (G2) leave no sanctioned path. Decision: `readConf`, the
  loader's own reader, pinned by this slice so the CLI forces no late gate amendment.
- **A `--conf <path>` CLI passthrough**: rejected — the conf root is `resolvePaths()`-owned
  identity, not a per-invocation argument; letting the CLI read a DIFFERENT conf than the
  serving process is exactly the ingest/query vector divergence the consistency invariant
  kills. If an operator needs a different conf, that is a different deployment, not a flag.

## Risks

- **Error wrapping + the lib's retry budget**: `OllamaEmbeddings` runs under LangChain's
  `AsyncCaller`, whose DEFAULT budget is `maxRetries ?? 6` with p-retry's 1000 ms × factor-2
  backoff and NO status filtering (a 404 model-not-found retries all six times — verified in
  `@langchain/core/dist/utils/async_caller.js`), so an unpinned budget means 1–2 minutes of
  stall in production and a red-by-timeout fake-failure test. That budget is therefore a
  **constructor parameter this slice sets**: production `maxRetries: 1` (one bounded ~1 s
  attempt at a transient blip; the failure still surfaces, never a silent success), tests
  inject **0** so the fake failure completes in milliseconds. The builder's own catch-and-name
  wrapper is the loudness guarantee, and the unit test pins the message's model+host contents.
- (N-for-N off a corrected wire): the builder's length assertion guards a server that returns
  fewer vectors than texts; a server that returns MORE is equally caught (count equality is
  equality), and chroma's positional pairing treats any width as "one per id" — the check is
  intentionally at this seam because NEITHER engine checks.
- **Silent-strip regression is the failure this slice fixes**: if a future schema refactor
  reverts the section to stripped, the accept-scenario fixture fails — the pin is intentionally
  of `getConf()` returning the parsed bag, not just not-throwing.
- **Threading is only half observable pre-live**: with no getter on the facade, unit proof of
  the EF's reach-through is type-wiring + construction-no-contact; the behavioral proof
  (configured ingest embedding through ollama, vs the 86 MB download when unconfigured) arrives
  with slice 3's CLI and is named here so nobody "fixes" an unobservability that the next slice
  resolves.
- **Live smoke's model availability**: the opt-in test bails unless the conf-named model appears
  in `/api/tags` — a not-pulled model skips it instead of failing every local run; the operator
  step is stated in `conf.example.yaml`.
- **The moved ConfigLoader site**: the G3 gate counts occurrences, so the move keeps it at one —
  but any future reader auditing boot.ts for the site must follow it to main.ts; the boot side
  comment states the handoff.
- Operator `.env` files (root and `apps/server/.env`) are gitignored and **untouched**; the RAG
  fix is template-only, per the series brief.
