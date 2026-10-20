/**
 * The agent runtime: one deep agent, the orchestrator, per-domain subagents,
 * and one answer per `ask`.
 *
 * **Constructed ONCE at startup.** The config memoizes and the domains are
 * predefined, so per-request construction would graph-compile per request and
 * break checkpointer thread continuity — the runtime is a startup object, not
 * a per-question factory. S4's entry point owns the construction; `main.ts`
 * still knows nothing about it.
 *
 * **`ask` is the whole output contract (v7 simplification), now streamed.**
 * One question → orchestrator → `task` → domain subagents → the plain final
 * answer. `streamRun` opens the agent's NON-TOKEN updates stream
 * (`streamMode: "updates", subgraphs: true` — the per-token chunk
 * materialization of the token-yielding projection is gone) and translates
 * it into the typed `RunEvent` series (`run-stream.ts` — the ONE deepagents-risk holder),
 * and `ask` is rebuilt ON TOP of it: it consumes the stream and returns exactly
 * `run.done.answer`, so the two contracts cannot drift and either entry pays
 * ONE graph run. The REPL consumes `ask` only; the SSE transport (card 4)
 * consumes `streamRun` only.
 *
 * **The thread id is the caller's.** The checkpointer keys on it: same id
 * reuses the thread's state (continuity), a fresh one starts clean, and an
 * omitted one gets a runtime-generated one — the REPL/session owns continuity,
 * the runtime only defaults it.
 *
 * **Skills are one injected root; the group convention stays inside.** `skills`
 * is the skills content directory (tracked tree, resolved by `resolvePaths`),
 * and when present the runtime mounts ONE read-only `CompositeBackend` over
 * it: the skills tree is the DEFAULT backend (a plain `FilesystemBackend`),
 * and a `"/reports/"` route lands delivered reports on a second
 * `FilesystemBackend` over the resolved reports dir — deepagents' prefix
 * stripping routes `/reports/<name>.md` through it while `/analysis/…` keeps
 * going to the default, so every agent reads past reports through its OWN fs
 * tools (ls/read_file/glob/grep) with no new tool anywhere. The deny-write
 * permission both answers write/edit AND delete (delete is write-class in
 * deepagents), `virtualMode` confines both backends to their own tree, and
 * the `"/analysis/"` group is handed to every domain subagent
 * (`SubAgent.skills` — custom subagents do NOT inherit, so the spec must carry
 * it), the `/reporting/` group rides the redactor's spec — and, since the
 * config-folder card's slice 3, the ORCHESTRATOR carries its OWN `/orchestrating/`
 * group on the top-level `skills` option (`ORCHESTRATOR_SKILL_SOURCES`, only when
 * the seam is wired, SOURCES-relative to the composite root — never the absolute
 * `deps.skills` path). The doers' procedures stay OUT of the delegator's prompt:
 * top-level skills do not inherit into the custom subagent specs. `undefined`
 * wiring keeps the exact option bag: the
 * default `StateBackend` graph, byte for byte. A missing skills root is not
 * silent — the loader below never warns for an absent dir (its `ls` swallows
 * errors into an empty listing) — so the wiring checks existence once and
 * emits ONE `console.warn` naming the path, then proceeds wired: a repairable
 * git-tracked tree is not an outage. The warn is stderr, before the REPL.
 *
 * **Models are the conf roles, injected.** `models.orchestrator` drives the
 * top-level agent, `models.subagents` every domain subagent, and
 * `models.reportWriter` the redactor (S6: the writer role) — the three MAY be
 * different instances/providers, decided by the caller reading conf's
 * `llm.*` — a missing key fails in chat-model's construction (S1).
 *
 * **The checkpointer is injected.** The thread id is the continuity key, and
 * the STORAGE behind it is the caller's composition: `deps.checkpointer` is
 * a langgraph `BaseCheckpointSaver` — `PostgresSaver` over the shared pg pool
 * in `main.ts` (durable, REPL and API runs alike), `MemorySaver` in the
 * offline test fakes. The deepagents/langgraph pair rejects the boolean
 * literal for root graphs ("checkpointer: true cannot be used for root
 * graphs"), which is why the runtime carries a saver rather than a flag.
 */

import { existsSync } from "node:fs";
import {
	CompositeBackend,
	createDeepAgent,
	FilesystemBackend,
	type AnyBackendProtocol,
	type DeepAgent,
	type FilesystemPermission,
	type SubAgent,
} from "deepagents";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import type { ConfigLoader } from "config";
import type { RunEventDraft } from "./run-events";
import { runEventStream, type RunProgressHook } from "./run-stream";
import { buildDomainSubagentSpecs } from "./domain-subagents";
import { buildRedactorSpec } from "./redactor";
import { kpiDigest, orchestratorPrompt } from "./prompts-binding";
import { type MakeKpiToolsOptions, contextErrorShield, ToolSurfaceError } from "./tools";
import type { DataLayer } from "../data-access";

export { lastAiText } from "./run-stream";

export interface AgentRuntimeDeps {
	/** The metric layer's loader, injected (no second construction — gate G3). */
	configLoader: ConfigLoader;
	/** The data layer the S2 tools operate through, injected. */
	dataLayer: DataLayer;
	/** The conf-declared role models; MAY differ. */
	models: {
		orchestrator: BaseLanguageModel;
		subagents: BaseLanguageModel;
		/**
		 * The redactor's conf role (`llm.reportWriter`) — REQUIRED: its spec
		 * holds a construction-time reference, so the instance must exist by
		 * startup.
		 */
		reportWriter: BaseLanguageModel;
	};
	/**
	 * The resolved reports directory `write_report` delivers into — the
	 * resolver's derived default with the operator's conf `reports:` override
	 * already applied (`src/reports-dir.ts`). The runtime owns nothing about
	 * WHERE that is; it just hands the one path to the redactor's tool.
	 */
	reportsDir: string;
	/**
	 * The resolved plots directory the `create_plot` tool writes its SVG
	 * renders into — composed exactly like `reportsDir` (`src/plots-dir.ts`),
	 * injected, not resolved here: the runtime owns nothing about WHERE that is.
	 */
	plotsDir: string;
	/** S2's registration-only seam, handed straight through to the tool surface. */
	allowNativeSql?: boolean;
	/**
	 * The skills content ROOT, one path (resolved by `resolvePaths`; since the
	 * config-folder card slice 2, ENV-OVERRIDABLE via `SKILLS_PATH`, defaulting to
	 * the tracked `src/agents/skills` fallback). The deepagents-relative group
	 * convention (`/analysis/` for the domain
	 * subagents) is the runtime's own knowledge below, never main's payload.
	 */
	skills?: string;
	/**
	 * The prompts ROOT, one path — slice 2's new seam (`PROMPTS_PATH` ?? the
	 * tracked `src/agents/prompts` fallback): threaded to the three prompt
	 * bindings' optional trailing argument, per call, never module state.
	 */
	prompts?: string;
	/**
	 * The checkpointer the thread ids persist through — REQUIRED, caller-owned
	 * composition. `PostgresSaver` (durable, both entries) in `main.ts`,
	 * `MemorySaver` in the offline fakes; the runtime owns only the wiring.
	 */
	checkpointer: BaseCheckpointSaver;
}

export interface AgentRuntime {
	/**
	 * One question → orchestrator → task → domain subagents → the PLAIN final
	 * answer. `threadId` is a caller-supplied argument (the REPL/session owns
	 * it); omitted gets a runtime-generated one. Built ON TOP of `streamRun`:
	 * ONE graph run either way — `ask` returns exactly `run.done.answer`.
	 */
	ask(prompt: string, threadId?: string): Promise<string>;
	/**
	 * The same run as `ask`, as ONE ordered series of typed, transport-agnostic
	 * events: `run.start` first, then the tool / subagent activity, then exactly
	 * one terminal (`run.done` with the answer `ask` returns, or `run.failed`).
	 * Series are IDENTITY-LESS drafts (`RunEventDraft`): the consuming registry
	 * stamps `runId`/`threadId`/`seq` — the ONE stamper (`run-stream.ts`). The
	 * optional `onProgress` hook is touched per observed updates chunk and per
	 * yielded frame (the run-visibility card's progress face; the interface is
	 * run-stream's own). The run is eager — dropping the consumer does not
	 * abort it — and nothing here names any transport.
	 *
	 * Optional AT THE TYPE LEVEL only: the REPL suite's fake runtime is
	 * untouchable-and-green (it asks, it never streams), while every runtime
	 * this layer builds — the object card 4 consumes — carries the face.
	 */
	streamRun?(prompt: string, threadId?: string, onProgress?: RunProgressHook): AsyncIterable<RunEventDraft>;
	/** One row per domain, with its KPI count — the live memo, read per call. */
	listDomains(): Promise<{ id: string; name: string; kpis: number }[]>;
	/** The KPI digest (id — name lines), scoped or whole layer; unknown domain is a repairable throw. */
	listKpis(domainId?: string): Promise<string>;
}

/**
 * The deepagents-relative skill group the domain doers carry — after the skills
 * root, this is runtime knowledge. The redactor's `/reporting/` group is its own
 * module's constant (`redactor.ts`), and — since slice 3 of the config-folder
 * card — the ORCHESTRATOR has its own one parallel to both:
 * `ORCHESTRATOR_SKILL_SOURCES` (below).
 *
 * deepagents 1.15.1 mounts a top-level `skills` for the TOP agent only; the
 * custom `SubAgent` specs (built per domain, and the redactor) do not inherit
 * it, which is why their sources ride their own spec fields and why "the
 * orchestrator's group" can exist without painting the doers' procedures into
 * the delegator's prompt — the property `skills-wiring.test.ts` pins.
 */
export const ORCHESTRATOR_SKILL_SOURCES = ["/orchestrating/"] as const;
const DOMAIN_SKILL_SOURCES = ["/analysis/"] as const;

/**
 * The composite's reports route — the ONLY routing addition to the shared fs
 * surface. Deepagents routes every path starting with (or equal to) this
 * prefix into the reports backend, stripping the prefix, so `/reports/<name>`
 * is the agents' logical address for a delivered report file.
 */
const REPORTS_ROUTE = "/reports/" as const;

/**
 * Assemble the runtime. The subagents are compiled with the conf's `subagents`
 * model and the orchestrator with its own — the two roles' divergence is a
 * conf decision this function simply carries.
 *
 * The skills seam, when wired: ONE read-only `CompositeBackend` per agent —
 * the skills tree as the default backend, the resolved reports dir on the
 * `"/reports/"` route (T6), and the `"/analysis/"` group passed to every
 * domain subagent — a plain optional positional pass-through into
 * `buildDomainSubagentSpecs`, not a group decision there. Both backends'
 * constructors are inert over a missing root (`FilesystemBackend` stats only
 * at tool time), so construction never breaks on an uncreated `reports/` —
 * the tool-time behavior is an empty listing or a not-found marking, never a
 * thrown agent surface, and that grace is tested, not warned about.
 */
export async function createAgentRuntime(deps: AgentRuntimeDeps): Promise<AgentRuntime> {
	const cfg = await deps.configLoader.get();
	const toolOptions: MakeKpiToolsOptions = { allowNativeSql: deps.allowNativeSql };
	// The wiring owns both shapes: the backend (which IS the fs-tool surface for
	// every agent) and the permit list (a spec-level override would REPLACE the
	// inherited rules — none of ours declares one, so they all inherit). Absent
	// `skills` keeps every key off the bag: today's option bag, untouched.
	const skillsOptions: { backend?: AnyBackendProtocol; permissions?: FilesystemPermission[] } = deps.skills
		? {
				// The ONE read surface every agent shares. Routing is deepagents'
				// own prefix stripping: `/reports/<file>` lands on the reports
				// backend keyed `/file`, `/analysis/…` stays on the skills tree.
				// Reads work for both; the deny-write rule is evaluated at the
				// TOOL level against the LOGICAL path — before any routing — so
				// `/reports/…` writes are denied by the same top-level rule that
				// guards the skills tree, and `write_report` stays the only
				// writer of report files. `virtualMode` confines each backend to
				// its own root even under the composite.
				backend: new CompositeBackend(
					new FilesystemBackend({ rootDir: deps.skills, virtualMode: true }),
					{ [REPORTS_ROUTE]: new FilesystemBackend({ rootDir: deps.reportsDir, virtualMode: true }) },
				),
				// `virtualMode` already confines every agent to the routed tree; the
				// deny rule makes both trees read-only, and `delete` consults the SAME
				// write-class rules (deepagents' delete tool reports the deny with
				// its own parenthetical). First match wins; permissive default.
				permissions: [{ operations: ["write"], paths: ["/**"], mode: "deny" }],
			}
		: {};
	if (deps.skills && !existsSync(deps.skills)) {
		// The loader can NEVER warn for a missing dir (its `ls` swallows errors
		// into an empty listing and the skill list just comes back empty). One
		// construction-time warn names the path; the ask keeps working, skill-less.
		console.warn(`Skills directory not found: ${deps.skills} (agents run without skills)`);
	}
	const subagents: SubAgent[] = await buildDomainSubagentSpecs(
		deps.configLoader,
		deps.dataLayer,
		deps.models.subagents,
		toolOptions,
		// The plots dir rides beside the tool options — the eighth tool's one path.
		deps.plotsDir,
		// `/analysis/` is OUR constant surfaced only when the seam is wired.
		deps.skills ? DOMAIN_SKILL_SOURCES : undefined,
		// The context-error shield rides EVERY domain spec — `search_company_context`
		// is the one surface that lives nowhere else, and the spec is the only mount
		// its middleware reaches (top-level middleware never reaches non-forked
		// subagents). The redactor carries no context tool, so no shield for it.
		[contextErrorShield()],
		// slice 2's prompts seam, threaded to each spec's system binding.
		deps.prompts,
	);
	// The redactor is born OUTSIDE the domain registry — not a domain, not a
	// `DOMAIN_TOOL_NAMES` member — and joins the delegation list beside it: its
	// ONE tool writes into the injected reports dir, its skills group is the
	// agent layer's `/reporting/`, and its model is the caller's third role.
	subagents.push(
		buildRedactorSpec({
			model: deps.models.reportWriter,
			reportsDir: deps.reportsDir,
			// The plots dir rides beside reportsDir: the redactor's one tool
			// validates `plots` ids against it (it never writes there).
			plotsDir: deps.plotsDir,
			// slice 2's prompts seam, like the other two bindings.
			promptsDir: deps.prompts,
		}),
	);
	const agent: DeepAgent = createDeepAgent({
		model: deps.models.orchestrator,
		subagents,
		systemPrompt: orchestratorPrompt(cfg.domains, deps.prompts),
		checkpointer: deps.checkpointer,
		...skillsOptions,
		// Slice 3: the orchestrator's OWN group, only when the seam is wired. The
		// value is the SOURCES convention (`/orchestrating/`, relative to the
		// composite backend's root) — NOT `deps.skills`: that is the absolute FS
		// root, and an absolute source lands outside the virtualMode composite,
		// silently yielding an empty skills block. The constant rides the same
		// shape the domain specs' `/analysis/` and the redactor's `/reporting/`
		// use; the specs' own sources still dominate for doers (no inheritance),
		// so the orchestrator's procedures enter no delegate's prompt.
		...(deps.skills ? { skills: [...ORCHESTRATOR_SKILL_SOURCES] } : {}),
	});

	// The runtime's ask/stream face: ONE graph run either way. `streamRun`
	// opens the non-token updates stream and translates it; `ask` CONSUMES that
	// stream — exactly `run.done.answer` is returned, never a second invoke.
	const streamRun = (
		prompt: string,
		threadId?: string,
		onProgress?: RunProgressHook,
	): AsyncIterable<RunEventDraft> => runEventStream(agent, prompt, threadId ?? `ask-${crypto.randomUUID()}`, onProgress);
	return {
		async ask(prompt: string, threadId?: string): Promise<string> {
			for await (const event of streamRun(prompt, threadId)) {
				if (event.type === "run.done") {
					return event.answer;
				}
				if (event.type === "run.failed") {
					// The failure lane: the repl observes `errorMessage` — the failed
					// run's message text, not a fake successful answer.
					throw new Error(event.error);
				}
			}
			// Unreachable while the projection contract holds (exactly one
			// terminal, always emitted); the explicit throw keeps the signature honest.
			throw new Error("The run stream ended without a terminal event.");
		},
		streamRun,
		listDomains: async () => {
			// The LIVE memo, both halves, exactly as the S2 tool surface reads it —
			// no snapshot from construction time.
			const c = await deps.configLoader.get();
			return c.domains.map((d) => ({ id: d.id, name: d.name, kpis: c.kpis.filter((k) => k.domain === d.id).length }));
		},
		listKpis: async (domainId?: string) => {
			const c = await deps.configLoader.get();
			if (domainId === undefined) {
				// One digest builder for prompt and browse: the two can never drift.
				return kpiDigest(c.kpis);
			}
			const domain = c.domains.find((d) => d.id === domainId);
			// Repairable unknown-domain hint: the fix is exactly what the message says.
			if (domain === undefined) {
				const available = c.domains.map((d) => d.id);
				throw new ToolSurfaceError(
					`No domain '${domainId}'. Available domains: ${available.length > 0 ? available.join(", ") : "(none)"}.`,
				);
			}
			// Same construction as the subagent prompt's KPIs-available line.
			return kpiDigest(c.kpis.filter((k) => k.domain === domain.id));
		},
	};
}
