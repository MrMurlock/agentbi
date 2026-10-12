# Agent runtime S1 — the two-rung boot ladder, a required `conf.yaml llm:` section, and the pre-provisioned catalogue

- Status: Done (d46639d)
- Classification: **architectural.** Boot becomes an independent two-rung ladder (Stage A = the
  catalogue's fallback rung; Stage B = KPI generation), the domain catalogue becomes tracked,
  hand-authored YAML, and LLM model identities move from env guesses into a required, fail-loud
  `conf.yaml llm:` section. First of the agent-runtime series **S1→S4**; each slice's card names its
  dependencies. **AGENTS.md / docs cross-updates are owned by S4** (the series' docs slice) — this
  card only asserts the behaviour they will document.
- The consolidated design record for this series was `/tmp/opencode/agentbi-shape-v7.md` (shape
  session v1→v7, user-approved); the decision history lives in this session. Where a slice needs a
  settled "why", the card states it inline.

## Outcome

A fresh clone boots a server whose domain catalogue is **hand-authored YAML tracked in git** at the
default CONFIG_ROOT (`apps/server/config/kpis/domains/*.yaml`), whose KPIs are still generated
by the LLM when absent, and whose boot **never deletes the catalogue** outside an explicit admin
cascade. Model identities (orchestrator, subagents, kpiGenerator, reportWriter) are declared in
`conf.yaml` and validated loudly at read time; API keys stay in `.env`. `--force-gen` is gone,
replaced by two bare argv booleans: `--force-kpi-gen` (rung 2 only) and `--force-domain-gen`
(cascade — both rungs, pre-clear archive). A zero-KPI layer beside a `generated.log` **fails the
boot** instead of being served silently. The agent layer itself is NOT in this slice (`chat-model.ts`
is construction-only); S2–S4 build on it.

## Scenarios

- Given a fresh clone with the committed catalogue and an authored conf.yaml, when boot runs with no
  `kpis/` and no log, then Stage A is skipped (`stageA: "skipped"`) and Stage B runs (`stageB: "ran"`),
  and `domains/` is byte-identical before/after.
- Given an empty CONFIG_ROOT with a conf.yaml, when boot runs, then rung 1 generates the catalogue
  (seeded by `domains.count`) and rung 2 generates KPIs, and `generated.log` records the run.
- Given a populated layer, when boot runs without flags, then both rungs skip and the layer serves.
- Given `kpis/` empty and `generated.log` present and no flag, when boot runs, then boot **throws**
  naming both recoveries — it never serves zero KPIs.
- Given `--force-domain-gen` on any layer, when boot runs, then both directories are archived
  PRE-CLEAR to `layer.bak/{domains,kpis}`, the layer is never read first, Stage A runs on the cleared
  state, Stage B runs unconditionally, and the budget's charges span both stages.
- Given a fresh clone with **no conf.yaml** (it is gitignored), when boot runs, then it throws
  `conf.yaml is missing at '<root>' — author it with the required llm: section …` and creates
  **no directory**.

## Constraints

- Gates G1–G4 are inviolable throughout the series: no `import.meta.` in production code; no test
  reaches `src/main.ts` (G2); one `new ConfigLoader` and one `publish` call site (G3 — `realDeps`
  stays the sole constructor); no global service reset (G4).
- Packages stay agent-free: `packages/config` may gain the conf schema delta only; `packages/kpi-generator`
  is UNCHANGED (Stage A stays as rung 1; it already accepts a `{ model }` option and reads keys from env).
- `resolvePaths()` is untouched: the root still comes from `CONFIG_ROOT` or the cwd default; nothing
  is hardcoded.
- `.gitignore` gains the exception exactly for `domains/` — `kpis/`, `conf.yaml`, `generated.log`,
  `layer.bak` stay ignored. (`src/agents/prompts/*.md`, scheduled in S3, need no exception — `src/` is tracked.)

## Interface — `packages/config` (the only package delta)

```yaml
# conf.yaml (gitignored; REQUIRED for boot — a missing or partial llm: section fails the read loudly;
# a fresh clone must author it before the first boot)
domains:
  count: 6            # Stage A (rung 1) seed — load-bearing again; 1..9
llm:                  # REQUIRED section
  orchestrator: { provider: zen,    model: <zen-model-id> }
  subagents:    { provider: zen,    model: <zen-model-id> }   # may differ from orchestrator
  kpiGenerator: { provider: zen,    model: <zen-model-id> }   # zen ONLY (the package's one transport)
  reportWriter: { provider: zen,    model: <anything> }       # future role, identity validated NOW
```

```ts
// packages/config/src/kpi.schema.ts (illustrative delta)
export const LLM_PROVIDERS = ["zen", "google", "ollama"] as const;

export const LlmRoleSchema = z.object({
	provider: z.enum(LLM_PROVIDERS),
	model: z.string().min(1),
});

export const ConfDefinitionSchema = z.object({
	domains: z.object({
		count: z.int().min(1).max(9),        // unchanged
		names: z.array(z.string().min(1)).optional(),
	}),
	/** REQUIRED (fail-loud placement: the conf read rejects without it, so the failure happens before
	 *  any LLM factory runs). All four roles present — a conf naming three roles is a typo wearing a
	 *  fourth's clothes. ABSENT FILE ⇒ getConf() returns null, which boot's named-throw guard catches
	 *  (below) — the schema is never reached for a file that does not exist. */
	llm: z.object({
		orchestrator: LlmRoleSchema,
		subagents: LlmRoleSchema,
		kpiGenerator: LlmRoleSchema,
		reportWriter: LlmRoleSchema, // added NOW so the future report slice changes data, not schema
	}).refine((llm) => llm.kpiGenerator.provider === "zen", {
		message: 'llm.kpiGenerator.provider must be "zen": the generator has one transport (packages/kpi-generator/src/llm.ts)',
	}),
});
// CONFIG_FORMAT_VERSION bumps by one. Loader tests: valid llm; missing section → throw naming it;
// partial section → throw; non-zen kpiGenerator → throw; "google"/"ollama" valid for agent roles.
```

**Placement is boot level, not loader level.** `getConf()` keeps its contract (`ConfDefinition | null`
— `null` when the file is absent, a zod throw on invalid content). Its existing callers are boot's own
`seedFrom` + tests, and changing the contract would widen the blast radius; boot is the one composition
point every rung's model read passes through. The server-side `roleModel(conf | null, role)` null-throw
is a type-level safety net only.

## Interface — `apps/server/src/boot.ts` (the ladder)

```ts
export interface BootOptions {
	paths: ResolvedPaths;
	/** Rung 2 only: back up + clear kpis/ and re-run Stage B, whatever populated the layer. */
	forceKpiGen?: boolean;
	/** CASCADE: pre-clear archive of BOTH dirs, then Stage A + Stage B (the old --force-gen, explicit). */
	forceDomainGen?: boolean;
}

export interface BootDeps {
	dataLayer: DataLayer;
	configLoader: ConfigLoader;
	/** The model id arrives from conf's llm.kpiGenerator, read inside boot (it already reads getConf for the seed). */
	createLlm: (model: string) => LLMClient;
}

export interface BootResult {
	registry: ServiceRegistry;
	config: Config;
	root: string;
	stageA: "skipped" | "ran";
	/** `"failed"` cannot be observed: a failed Stage B throws out of boot before any result is built. */
	stageB: "skipped-populated" | "ran";
	backupPath: string | null;
	budget: { max: number; spent: number; attempts: number } | null;
}
```

### The ordered ladder (numbered to match the sketch below)

1. Boot-log line naming the absolute root — verbatim.
2. **Absent-conf guard, BEFORE `mkdir`** — `getConf()` on a nonexistent root returns `null`
   harmlessly (`ConfigLoader`'s `readConfFile` begins with `existsSync`), so the failure creates
   **no directory**. Missing → named throw; invalid → wrapped (`conf.yaml at '<root>' is invalid: ⋯`).
3. `mkdirSync(root, { recursive: true })` — verbatim, now post-guard.
4. `registry.publish(...)` — verbatim (the solo `publish` site, gate G3).
5. **One `CallBudget(MAX_CALLS = 30)` above both rungs**, threaded into `runStageA` AND `runStageB`
   (rung-1 worst case 3 calls; rung-2 worst case 9×3 = 27, +3 headroom; `domains.count ≤ 9` is safe
   only under the shared invariant).
6. Cascade branch: WARNING → **`backUpAndClearBoth(root)` PRE-CLEAR** (both dirs archived while they
   still hold the layer the operator is replacing) → rung 2 is reached with the cleared state.
   Non-cascade: `readLayerOrTriage` (body verbatim; failure advice now adds `--force-domain-gen`).
7. **Rung 1** — runs iff coldStart (the COLD_START both-empty triage) or cascade. Tracked catalogue on
   a fresh clone ⇒ `get()` succeeds ⇒ rung 1 skips (the admin-authored path). Stage A + short-catalogue
   hard failure verbatim; re-read from the memo.
8. **Rung 2, check 1** — `kpis.length > 0 && !forceKpiGen && !cascade` → `skipped-populated`.
9. **Rung 2, check 2** — kpis empty and `!forceKpiGen` and `!cascade` and log present → **throw**,
   naming both recoveries (`--force-kpi-gen`; or `rm generated.log` after fixing the cause).
10. **Rung 2, run** — `backUpAndClearKpis` otherwise (the catalogue is NEVER deleted outside a cascade)
    → Stage B → `generated.log` written on success **or throw** → `stageB === "failed"` throws explicitly.
11. Serve the memo. `BootResult` per the interface above.

```ts
// apps/server/src/boot.ts (illustrative — the decisive bodies; scaffolding per the ladder above)
export async function boot(deps: BootDeps, options: BootOptions, registry: ServiceRegistry = servicesModule): Promise<BootResult> {
	const root = resolve(options.paths.root);
	console.log(`Metric layer root: ${root}`);

	// step 2 — the guard. readConfFile() begins with existsSync, so a nonexistent root returns null
	// harmlessly and the failure leaves NO directory behind.
	let conf;
	try {
		conf = deps.configLoader.getConf(); // zod validates, including the REQUIRED llm section
	} catch (error) {
		throw new Error(`conf.yaml at '${root}' is invalid: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (conf === null) {
		throw new Error(`conf.yaml is missing at '${root}' — author it with the required llm: section (orchestrator, subagents, kpiGenerator, reportWriter); see docs/CONTEXT.md.`);
	}
	const seed = seedFrom(conf);                                     // verbatim; count is rung 1's seed again
	const generatorModel = conf.llm.kpiGenerator.model;              // schema guarantees presence + provider "zen"

	mkdirSync(root, { recursive: true });                            // step 3
	registry.publish({ dataLayer: deps.dataLayer, configLoader: deps.configLoader }); // step 4

	const budget = createCallBudget(MAX_CALLS);                      // step 5 — ONE budget, both rungs

	const cascade = options.forceDomainGen === true;
	let cascadeBackupPath: string | null = null;
	if (cascade) {
		// step 6 — pre-clear: archive FIRST, before anything runs or is read.
		cascadeBackupPath = backUpAndClearBoth(root);
		console.warn("WARNING: --force-domain-gen replaces BOTH rungs at operator request; the layer is not read first.");
	}
	const layer = cascade ? null : await readLayerOrTriage(deps.configLoader, root); // verbatim body, non-cascade
	const coldStart = !cascade && layer.domains.length === 0;

	// step 7 — rung 1; a cascade runs it ON the just-cleared state
	let stageA: "skipped" | "ran" = "skipped";
	if (cascade || coldStart) {
		await runStageA(deps, root, seed, generatorModel, budget);   // verbatim Stage A + short-catalogue hard fail
		stageA = "ran";
		await deps.configLoader.get();                              // re-read from the refreshed memo
	}

	// steps 8–10 — rung 2 over the (possibly just-committed, possibly cleared) memo
	const current = cascade || coldStart ? await deps.configLoader.get() : (layer as Config);
	if (current.kpis.length > 0 && options.forceKpiGen !== true && !cascade) {
		return { registry, config: current, root, stageA, stageB: "skipped-populated", backupPath: null, budget: null };
	}
	if (options.forceKpiGen !== true && !cascade && existsSync(join(root, GENERATED_LOG)) && current.kpis.length === 0) {
		// step 9 — HARD FAIL (v4): a Stage-B run happened and saved nothing; regenerate unchanged = loop.
		throw new Error(
			`${GENERATED_LOG} is present but the layer holds no KPIs, so the generation it recorded committed nothing. ` +
				"Re-running generation unchanged would loop. Recover by fixing the cause and passing --force-kpi-gen " +
				"(clears only kpis/), or remove generated.log AFTER fixing the cause — removal re-arms Stage B on every " +
				"boot until a run succeeds. The failed run's record is in the log.",
		);
	}
	// step 10 — the cascade reuses the pre-clear path; it never archives the just-generated catalogue
	const backupPath = cascade ? cascadeBackupPath : backUpAndClearKpis(root);
	const stageB = await runStageB(deps, root, generatorModel, budget); // verbatim Stage B + log lifecycle
	if (stageB === "failed") {                                       // explicit posture (current boot.ts:361–367)
		throw new Error(
			`Stage B failed, so the boot stops here: recover with --force-kpi-gen (clears only kpis/) or ` +
				`--force-domain-gen. The previous kpis/ are at '${backupPath}' — restore by hand. Record: ${join(root, GENERATED_LOG)}.`,
		);
	}
	return { registry, config: await deps.configLoader.get(), root, stageA, stageB, backupPath, budget: { ...budget } };
}
```

## chat-model — construction only (no agent wiring yet)

```ts
// apps/server/src/agents/chat-model.ts (illustrative) — the ONLY provider→class map in the repo
import { ChatOpenAI } from "@langchain/openai";        // NEW dependency line for apps/server
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { ChatOllama } from "@langchain/ollama";
import { ZEN_BASE_URL } from "kpi-generator";          // the exported constant — one source of the endpoint URL

export function roleModel(conf: ConfDefinition | null, role: ChatRole): RoleModelConf {
	if (conf === null) {
		throw new Error(`conf.yaml is not readable for this layer root: author it with the required llm: section ...`);
	}
	const roleConf = conf.llm[role];                     // required by schema; a missing role is authoring error
	return roleConf;                                     // FAIL-LOUD: no in-code provider defaults anywhere
}

function envKey(key: string): string {
	const value = process.env[key];
	if (value === undefined || value.trim() === "") {
		throw new Error(`${key} is not set: provider credentials live in .env, never in conf.yaml.`);
	}
	return value;
}

export function createChatModel(rc: RoleModelConf): BaseLanguageModel {
	switch (rc.provider) {
		case "zen":    return new ChatOpenAI({ model: rc.model, apiKey: envKey("OPENCODE_API_KEY"), configuration: { baseURL: ZEN_BASE_URL } });
		case "google": return new ChatGoogleGenerativeAI({ model: rc.model, apiKey: envKey("GOOGLE_API_KEY") });
		case "ollama": return new ChatOllama({ model: rc.model }); // no key; compose infra when invoked
	}
}
```

## Delivery slices (this card IS slice 1)

1. **All of the above, one slice.** It is independently verifiable without LLM keys/network
   (ScriptedLLM fakes `(model) => LLMClient`; the conf schema is a `packages/config` test group).
   Gitignore exception + the committed 6-domain catalogue land here; the agent runtime itself starts in S2.
   verification: config loader tests + server boot tests (real-ConfigLoader temp roots, ScriptedLLM) — `bun run test` 4/4.

## Verification

- Profile: **local-real** (real `ConfigLoader` on temp roots, real filesystem, ScriptedLLM for the
  generator path; conf schema verified in `packages/config`'s own suite).
- Evidence: the AC set below, plus gates G1–G4 green and root `bun run test` 4/4.
- Rationale: the ladder's states are filesystem facts; a temp root + the existing `boot.test.ts`
  harness is the smallest faithful proof. Optional live smoke (`bun run start`, real keys) stays operator-run.

## Acceptance criteria

1. `git ls-files apps/server/config/kpis/domains` non-empty; the files parse through a fresh `ConfigLoader`.
2. Fresh-clone ladder: `stageA: "skipped"`, `stageB: "ran"` (ScriptedLLM); `domains/` byte-identical.
3. Empty root + conf.yaml: Stage A from the `domains.count` seed, then Stage B; log written; nothing pre-existed.
4. Populated layer: `stageA: "skipped"` / `stageB: "skipped-populated"`, zero LLM factory invocations.
5. **Rung-2 hard fail**: kpis empty + log present + not forced/not cascade → throw naming both recoveries;
   no backup, no generation charged.
6. `--force-kpi-gen` and cascade bypass that throw (log rewritten by the Stage-B lifecycle).
7. boot.test's old `skipped-logged` warning case is gone — retargeted to the throw's message shape.
8. **Absent/partial conf**: no conf.yaml → the named throw BEFORE `mkdirSync` (asserted: no target
   directory exists after the failed boot); `llm`-section-missing → the zod rejection surfaced by the
   wrap as `conf.yaml at '<root>' is invalid: <cause>`; cascade with no conf.yaml → the SAME guard throw.
9. `--force-kpi-gen` on a populated layer → `layer.bak/kpis`, Stage B re-run, `domains/` untouched.
10. **Cascade**: on a populated layer (even orphan-KPI, `get()`-rejecting) → no read first; `layer.bak/{domains,kpis}`
    is a PRE-CLEAR archive (marker assertion: the backup's kpis/ equal the pre-boot layer); rung 1 on the
    cleared state; checks 8/9 bypassed via `!cascade` so Stage B ALWAYS runs; `stageB: "ran"` and a
    NON-null charged budget returned; fresh catalogue generated (no restore machinery exists).
11. Non-cold-start throw, not forced → fail naming the cause AND `--force-domain-gen`.
12. Conf delta ACs (valid/partial/missing-section/non-zen generator); `createChatModel` missing-key throw
    per provider (construction-only, no network).
13. Both stage helpers receive the SAME budget instance (`max: 30`); the `stageB === "failed"` throw fires
    and no `BootResult` exists — pinning `"skipped-populated" | "ran"` as exhaustive.
14. Gates G1–G4 green; `bun run test` 4/4; no `@/*` aliases; Biome style (tabs, 120, double quotes).

## Out of scope

- All agent tooling including the chat model's use (S2: tool surface; S3: orchestrator/subagents;
  S4: REPL + docs). The hono route. Stage A deletion (off the table). KPI-generation quality.

## Risks

- **Fresh clone must author gitignored conf.yaml before the first boot** (the guard fails pre-mkdir).
  S4's docs state it; the failure names the file, root, four roles, docs pointer.
- Cascade's deliberate read-bypass (operator consent) — the pre-clear archive + post-cascade re-read are
  the guards; the under-report hazard cannot fire (serve re-reads fresh).
- `BootResult` type change breaks `boot.test.ts` + one `main.ts` console line — stated, not hidden.
- `mimo-v2.5`'s tool-calling support is unverified until S3's smoke (one conf edit re-routes to google).
