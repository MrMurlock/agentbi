/**
 * The generation loop.
 *
 * Per domain: propose → execution-validate each candidate by probing its SQL
 * against the real data → accept on the real bar → retry with cause-chain
 * feedback on failure → hand the accepted set to `ConfigLoader.write()`.
 *
 * Three rules the rest of the design leans on, and which this file exists to
 * keep honest:
 *
 * 1. **Two budgets, visibly separate.** `maxCalls` is the global LLM budget for
 *    the whole run, held by the injected `CallBudget` and **shared with every
 *    other stage of that run** — Stage A proposes the domain catalogue this
 *    function consumes, and the two spend one ceiling between them rather than
 *    one each. `maxRetries` is a per-candidate cap on how many times one
 *    proposal may be re-proposed, counted per id for the whole run. A candidate
 *    that exhausts its own retries is dropped as *complex* and logged as such; a
 *    run that exhausts the global budget stops and says so. The old generator
 *    incremented its counter before awaiting and swallowed the throw, so a
 *    transient 429 permanently consumed budget and was indistinguishable from bad
 *    SQL.
 *
 * 2. **Three failure classes, never merged.** Bad SQL (with the engine's own
 *    message), a schema rejection (id-format or enum-values, with the zod
 *    reason), and transport or budget exhaustion. A caller that cannot tell a
 *    prompt problem from a quota problem cannot act on either, and the pilot's
 *    failure-reason split depends on the distinction. Every schema rejection is
 *    fed back with its reason rather than dropped, which is what has kept
 *    `id-format` and `enum-values` rejections at zero.
 *
 * 3. **`skipped` is the list of KPIs that were not written, and it is complete.**
 *    An id appears at most once, however many times it was proposed, and a
 *    candidate the run stopped working on — budget, transport, the end of a round
 *    ladder, an empty replacement — is recorded rather than dropped. An id that is
 *    recorded as given up on is never re-probed, so it cannot be written
 *    afterwards and contradict its own record. `reason` is the deepest cause the
 *    engine gave, with the bound values for a row-count rejection, so a binder
 *    artefact is never reported as a verdict on the model's SQL.
 *
 * 4. **Autonomous.** There is no approval gate anywhere in this file. A KPI is
 *    written because it executed and returned rows, or it is not written.
 */

import {
	KPIDefinitionSchema,
	type Config,
	type DomainDefinition,
	type KPIDefinition,
} from "config";
import type { ConfigLoader } from "config";
import type { DataIntegration } from "data-integration";
import { buildDataContext, buildRetryContext, scopeQuery, type DataContext, type QueryScope } from "./context";
import type { CallBudget } from "./budget";
import { createCallBudget } from "./budget";
import type { LLMClient } from "./llm";
import { verificationParameters } from "./parameters";
import { parseCandidates, proposalPrompt, retryPrompt, VOCABULARY } from "./prompt";
import { probeCandidate } from "./probe";

/**
 * The classes of "not written", kept apart on purpose. `kind` is what a caller
 * branches on; `reason` is the human sentence.
 */
export type SkipKind =
	| "unknown-domain"
	| "existing-id"
	| "schema"
	| "no-rows"
	| "complex"
	| "transport"
	| "budget"
	| "bad-response";

export interface SkippedKPI {
	kind: SkipKind;
	/** The proposed id, or null when the response itself was unusable. */
	id: string | null;
	reason: string;
	/** How many times this candidate was proposed, including the first attempt. */
	attempts?: number;
	/**
	 * The domain the candidate was proposed under, or the domain a run-level entry
	 * is about. Present on every entry, because a run that truncates otherwise
	 * leaves a caller unable to say which domains completed.
	 */
	domain?: string;
}

export interface GenerateKPIsResult {
	/** Ids committed, in commit order. */
	written: string[];
	skipped: SkippedKPI[];
	/**
	 * LLM calls **this stage charged**, which is what the budget is denominated in: a
	 * call that throws is handed its budget back, so a transient 429 does not
	 * permanently consume one.
	 *
	 * **A per-stage share, measured as a delta across this call's boundary** — not the
	 * run's total. The budget is shared, so before the change a run reported the same
	 * number twice and `generated.log` recorded Stage A's calls under Stage B's label,
	 * in the one file an operator is told to read when a wrong key has made the layer
	 * permanently empty. For the run's own totals, read the `CallBudget`.
	 *
	 * This is *not* what the run cost either. A 429 or a 401 is a real, billed HTTP
	 * request this field does not count. Read `llmAttempts` for spend, and
	 * `llmCalls - llmAttempts` is always ≤ 0 here too: the difference is the calls that
	 * were made and failed.
	 */
	llmCalls: number;
	/**
	 * LLM calls **this stage attempted**, counted when the budget unit is reserved, so
	 * it includes every call that failed in transport. Multiply this by a per-call
	 * cost to price the stage; `llmCalls` is what the shared budget was charged for.
	 */
	llmAttempts: number;
	summary: string;
}

export interface GenerateKPIsOptions {
	data: DataIntegration;
	/** The one loader for this process: it reads the catalogue and does the writing. */
	configLoader: ConfigLoader;
	llm: LLMClient;
	/**
	 * Retries per candidate, *after* the first attempt. Default 2, so 3 attempts.
	 */
	maxRetries?: number;
	/**
	 * The cap used to build this run's budget, when no `budget` is injected.
	 * Default 30. Distinct from `maxRetries`.
	 *
	 * **Ignored when `budget` is supplied**, because the budget's own `max` is then
	 * the ceiling — and the point of injecting one is that a ceiling shared with
	 * another stage cannot be stated twice. This stays so a caller running this
	 * stage alone still needs only one option.
	 */
	maxCalls?: number;
	/**
	 * The run's call budget, shared with every other stage of the same run.
	 *
	 * Injected rather than built here because this function cannot see another
	 * stage's spending: `maxCalls` as a number cannot express "thirty between
	 * both of us". `boot` constructs one and passes it to Stage A and Stage B.
	 */
	budget?: CallBudget;
	maxKPIsPerDomain?: number;
	/** Distinct-value ceiling per column. Default 25. */
	valuesLimit?: number;
	/** Character cap per column's value set; required with `valuesLimit`. */
	maxValueChars?: number;
	/** Clock, for provenance timestamps. Injected so tests are deterministic. */
	now?: () => Date;
}

/** The synthetic id a response that cannot be parsed is counted under. */
const UNPARSEABLE = "(unparseable response)";

/**
 * One candidate the domain has not resolved yet: what a retry would ask about,
 * and what to report if there is no retry left.
 *
 * The class is carried rather than recovered, so a candidate the run simply
 * stopped working on is reported as the thing that rejected it — not as whatever
 * happened to stop the *run*, and not as `bad-response` for a response that
 * parsed.
 */
interface OutstandingFailure {
	id: string;
	kind: SkipKind;
	/** The deepest cause the engine gave, or the zod issue, as the model is told. */
	reason: string;
	sql: string;
}

const DEFAULTS = {
	maxRetries: 2,
	maxCalls: 30,
	maxKPIsPerDomain: 5,
	valuesLimit: 25,
	maxValueChars: 65536,
} as const;

/** How one domain's ladder ended, and the only two facts the run's report needs. */
type DomainOutcome =
	/** Every candidate either accepted or terminally recorded. */
	| "settled"
	/** An empty `kpis` array with nothing outstanding: the model proposed no KPI. */
	| "proposed-nothing"
	/** An empty `kpis` array answering a failure: nothing was fixed, nothing re-asked. */
	| "empty-replacement"
	/** The global call budget ran out mid-ladder. */
	| "budget"
	/** The transport failed mid-ladder. */
	| "transport"
	/** The per-domain round ladder ran out with a candidate still unresolved. */
	| "rounds";

/** The zod rejection classes, which are fed back with their reason. */
function schemaKind(issues: { path: PropertyKey[]; message: string }[]): "id-format" | "enum-values" | "other-schema" {
	if (issues.some((issue) => issue.path[0] === "id" || issue.path[0] === "domain")) {
		return "id-format";
	}
	if (issues.some((issue) => issue.message.includes("values") || issue.path.some((p) => String(p) === "values"))) {
		return "enum-values";
	}
	return "other-schema";
}

function issuePath(issue: { path: PropertyKey[] }): string {
	return issue.path.map((segment) => String(segment)).join(".");
}

function mergeScopes(entries: readonly QueryScope[]): QueryScope {
	const relations: string[] = [];
	const aliases = new Map<string, string>();
	const ctes = new Set<string>();
	const missing: { table: string; column: string }[] = [];
	for (const scope of entries) {
		for (const relation of scope.relations) {
			if (!relations.includes(relation)) {
				relations.push(relation);
			}
		}
		for (const [alias, relation] of scope.aliases) {
			aliases.set(alias, relation);
		}
		for (const cte of scope.ctes) {
			ctes.add(cte);
		}
		for (const entry of scope.missing) {
			if (!missing.some((candidate) => candidate.table === entry.table && candidate.column === entry.column)) {
				missing.push(entry);
			}
		}
	}
	return { relations, aliases, ctes, missing };
}

/** A candidate's schema rejection, in the vocabulary the card specifies. */
function schemaSkipReason(kind: string, detail: string): string {
	switch (kind) {
		case "id-format":
			return `id not a valid slug: ${detail}`;
		case "enum-values":
			return `enum parameter needs values: ${detail}`;
		default:
			return `schema violation: ${detail}`;
	}
}

/**
 * Put a KPI in `skipped` — once per id, for the whole run.
 *
 * `skipped` is a list of KPIs that were not written, and the summary counts it by
 * class, so one KPI is one entry: a candidate rejected on three rounds is not
 * three, and a model re-proposing an id under each of six domains is not six. The
 * guard is here rather than in the callers because it is a property of the *list*,
 * not of any one path — the classes that bypass the retry counter entirely
 * (`existing-id`, `unknown-domain`) inflated exactly the same way, and a rule that
 * holds only where `attempt` happens to be called is a rule waiting to be broken.
 *
 * A record also marks the id **decided** for a terminal failure, which is the same
 * set that holds accepted and pre-existing ids: the model re-proposing an id it has
 * already lost is a decision this run has made and reported, and the card records
 * it doing exactly that. A later proposal is therefore silence — and, because a
 * decided id is never re-probed, it cannot be accepted afterwards and contradict
 * its own record.
 */
function record(
	deps: DomainDeps,
	kind: SkipKind,
	id: string,
	reason: string,
	attempts: number | undefined,
	decides: boolean,
): void {
	if (deps.reported.has(id)) {
		return;
	}
	deps.reported.add(id);
	if (decides) {
		deps.decided.add(id);
	}
	deps.skipped.push({
		kind,
		id,
		reason,
		...(attempts === undefined ? {} : { attempts }),
		domain: deps.domain,
	});
}

/**
 * One attempt of one candidate: counted every time, recorded when the candidate
 * has run out.
 *
 * The counter lives in a map owned by the *run* rather than by the round, which is
 * what makes the cap per-candidate: one dead candidate cannot exhaust another's
 * budget, and an id cannot be given a fresh allowance merely by being proposed
 * again under a different domain. (See `DomainDeps.attempts` for why that sharing
 * is kept even though it is not currently observable.)
 */
function attempt(
	deps: DomainDeps,
	id: string,
	kind: SkipKind,
	reason: string | ((count: number) => string),
): { count: number; outstanding: boolean } {
	const count = (deps.attempts.get(id) ?? 0) + 1;
	deps.attempts.set(id, count);
	const outstanding = count <= deps.maxRetries;
	if (!outstanding) {
		record(deps, kind, id, typeof reason === "function" ? reason(count) : reason, count, true);
	}
	return { count, outstanding };
}

/**
 * Report every candidate still outstanding when a domain's ladder ends early.
 *
 * `skipped` is the list of KPIs that were *not written*, and the summary counts it
 * by class — so a candidate the run simply stopped working on belongs in it.
 * Dropping it is how a dead KPI vanishes from the report and from the failure
 * split at the same time, and the split is the number the card's measurement rests
 * on. The two early returns this exists for are the budget and the transport; the
 * same omission is reachable at the end of the round ladder, and at an empty
 * replacement, so all of them come through here.
 *
 * `kind` overrides a candidate's own class, and only for the two cases where what
 * stopped it genuinely is not its SQL: the global budget and a failed call. Those
 * stay their own classes, so bad SQL, a schema rejection and a quota problem stay
 * machine-separable. Everything else keeps the class that rejected the candidate,
 * with the real cause it carried and a note on what the run did instead of
 * retrying it.
 *
 * Reporting also marks the candidate **decided**, because a recorded candidate is
 * terminal for this run: a later domain re-proposing it is dropped, so it cannot
 * then be written and leave `skipped` claiming a KPI was not written when it was.
 */
function abandon(feedback: readonly OutstandingFailure[], deps: DomainDeps, note: string, kind?: SkipKind): void {
	for (const item of feedback) {
		record(
			deps,
			kind ?? item.kind,
			item.id,
			`${item.reason} (not retried: ${note})`,
			deps.attempts.get(item.id),
			true,
		);
	}
}

/**
 * Propose KPIs per domain, execution-validate each candidate against the real data,
 * retry the failures with the engine's own messages, and write what returns rows
 * through `ConfigLoader.write`.
 *
 * ## This function has no trigger, and is not idempotent
 *
 * **Calling it costs money, and calling it twice costs twice.** It runs when asked
 * and pays for every call it makes. There is no guard here, and there used to be one
 * — `kpis.length > 0 && force !== true` — which was removed rather than supplemented,
 * for two reasons: it could not record that a run had *happened*, so a dataset the
 * model cannot certify was charged again on every import (6 calls, ≈70k prompt
 * tokens, ≈10 min, indefinitely); and after any successful run the layer holds KPIs,
 * so that guard would have **blocked** regeneration when new data arrived.
 *
 * **So if you need it to run at most once, you must ask first.** The one caller that
 * does is the server's boot path, which reads a one-bit presence flag beside the layer
 * and consults it before calling. That decision needs a filesystem and an application
 * path, which this package may not have: its own `surface.test.ts` asserts production
 * modules import nothing outside `config`, `data-integration` and
 * `@langchain/openai`. A second caller must make the same check, or accept the bill.
 */
export async function generateKPIs(options: GenerateKPIsOptions): Promise<GenerateKPIsResult> {
	const maxRetries = options.maxRetries ?? DEFAULTS.maxRetries;
	// The budget is **injected when the caller has one**, and built here otherwise so
	// this stage is still runnable alone. `maxCalls` only sets the cap in the second
	// case: an injected budget's own `max` is the ceiling, and a second number beside
	// it could only ever disagree.
	const budget: CallBudget = options.budget ?? createCallBudget(options.maxCalls ?? DEFAULTS.maxCalls);
	const maxKPIsPerDomain = options.maxKPIsPerDomain ?? DEFAULTS.maxKPIsPerDomain;
	const valuesLimit = options.valuesLimit ?? DEFAULTS.valuesLimit;
	const maxValueChars = options.maxValueChars ?? DEFAULTS.maxValueChars;

	// One read of the layer: the domain catalogue, the existing ids, and the memo
	// `write()` will replace later. `get()` is memoized, so this is one pass over
	// the config, not one per domain.
	// The budget is shared with the other stages, so this stage's own spend is a delta
	// across the call's boundary. Captured before anything can spend.
	const spentBefore = budget.spent;
	const attemptsBefore = budget.attempts;

	const config: Config = await options.configLoader.get();
	// `configured` is what the layer held on arrival and stays read-only, because
	// "existing id" is a claim about what was already decided. `decided` also grows
	// with every id this run settles — accepted *or* terminally rejected — so a
	// re-proposal of one of those is silence rather than a second report of the same
	// KPI, and the two claims cannot end up in `skipped` and `written` at once.
	const configured = new Set(config.kpis.map((kpi) => kpi.id));
	const decided = new Set(configured);
	const knownDomains = new Set(config.domains.map((domain) => domain.id));

	// There is deliberately no trigger here. The JSDoc above says what that costs a
	// caller; this comment says why the guard went, because that is a fact about the
	// code rather than about the caller. The old condition was
	// `kpis.length > 0 && force !== true`: it could not record that a run had
	// happened, so an empty result was charged for again on every import, and after
	// any successful run it would short-circuit and block regeneration when new data
	// arrived. The skip now belongs to whoever owns the application's data directory.

	// The context is built once, before the first call, and reused for every
	// domain and every retry. Both bounds must be passed: `describe` throws when
	// `valuesLimit` is set without a cap.
	const context = await buildDataContext(options.data, { valuesLimit, maxValueChars });
	const domains = config.domains;

	const skipped: SkippedKPI[] = [];
	const accepted: KPIDefinition[] = [];
	/** Per-id attempt counts for the whole run: the retry cap is per candidate. */
	const attempts = new Map<string, number>();
	/** Per-id "already in `skipped`" marks, for the whole run. */
	const reported = new Set<string>();
	const silentDomains: string[] = [];
	/**
	 * Whether **this run** truncated. Distinct from `budget.exhausted`, which is the
	 * derived "no room left" and which a handed-back transport call can clear: a run
	 * that truncated stays truncated for the rest of its life, because the domains it
	 * kept out are already reported and will not be revisited.
	 */
	let budgetExhausted = false;

	// The budget as a *stated precondition*, not a derived value. `domains ×
	// (maxRetries + 1)` is the worst case — every domain burning every retry — and
	// the expected case is far below it, so `maxCalls` is deliberately not derived
	// from it: auto-raising the budget to a domain count that is itself
	// data-dependent would make cost unbounded, and the card fixes the default at
	// 30. What is derived is the *check*, because a budget below the worst case
	// truncates: the domains after the truncation point are reported, so the run is
	// not silent — but a run that truncates without saying so reads as a complete
	// run with a few failures, and the failure split then gets attributed to the
	// prompt when the cause was the budget. That is the misattribution this warns
	// about, so it is stated before any call is made.
	const callCeiling = domains.length * (maxRetries + 1);
	if (budget.max < callCeiling) {
		console.warn(
			`KPI generation: the LLM call budget (${budget.max}) is below this run's worst case ` +
				`(${domains.length} domain(s) x ${maxRetries + 1} rounds = ${callCeiling} calls), ` +
				"so generation will stop early and the domains it never reached will be reported as skipped",
		);
	}

	// Indexed rather than `for…of` so a truncation can name every domain it kept
	// out, not only the first.
	for (const [index, domain] of domains.entries()) {
		if (budgetExhausted || !budget.hasBudget()) {
			// One entry per domain the truncation kept out, each naming itself: a
			// single "budget exhausted" line with no domain cannot tell a caller
			// which domains completed. The domain that ran the budget out reports its
			// own outstanding candidates from inside `runDomain`, so this is not the
			// same exhaustion counted twice.
			for (const remaining of domains.slice(index)) {
				skipped.push({
					kind: "budget",
					id: null,
					reason: "LLM call budget exhausted before this domain was attempted",
					domain: remaining.id,
				});
			}
			budgetExhausted = true;
			break;
		}
		const outcome = await runDomain(domain, {
			domain: domain.id,
			context,
			decided,
			reported,
			configured,
			knownDomains,
			attempts,
			maxRetries,
			maxKPIsPerDomain,
			llm: options.llm,
			data: options.data,
			accepted,
			skipped,
			// The ladder's three budget hooks are now the shared budget's own three
			// operations, unchanged in behaviour. That is the whole of the difference
			// between this and the version that kept the counters here: a second stage
			// can now spend the same ceiling, and it does so by calling these.
			reserveCall: () => budget.reserve(),
			releaseCall: () => budget.release(),
			hasBudget: () => budget.hasBudget(),
		});
		if (outcome === "budget") {
			budgetExhausted = true;
		}
		if (outcome === "proposed-nothing") {
			silentDomains.push(domain.id);
		}
	}

	const writeResult =
		accepted.length === 0
			? { written: [] as string[], failed: [] as { id: string; reason: string }[] }
			: await withProvenance(options.configLoader, accepted, context, options.now);

	for (const failure of writeResult.failed) {
		skipped.push({ kind: "schema", id: failure.id, reason: failure.reason });
	}

	return {
		written: writeResult.written,
		skipped,
		// Read off the budget rather than off locals, so a run that shared its ceiling
		// with another stage reports only **its own** share. The two counts together
		// are the run's cost; neither is the whole of it when a budget was shared.
		llmCalls: budget.spent - spentBefore,
		llmAttempts: budget.attempts - attemptsBefore,
		summary: buildSummary({
			domains: domains.length,
			accepted: accepted.length,
			written: writeResult.written.length,
			skipped,
			budgetExhausted,
			silentDomains,
			callCeiling,
			maxCalls: budget.max,
			budgetSpent: budget.spent,
		}),
	};
}

interface DomainDeps {
	/** The domain being worked on, so every record it produces names one. */
	domain: string;
	context: DataContext;
	/** Every id this run has settled: already written, pre-existing, or given up on. */
	decided: Set<string>;
	/** Every id already in `skipped`, so a KPI is listed once however often it is proposed. */
	reported: Set<string>;
	/** Only the ids the layer held on arrival, which is what "existing" means. */
	configured: Set<string>;
	knownDomains: Set<string>;
	/**
	 * Per-candidate attempt counts, **shared by the whole run** rather than rebuilt
	 * per domain.
	 *
	 * Mutation-verified as currently equivalent to a per-domain map: every exit
	 * from a domain's ladder records its outstanding candidates, and recording marks
	 * the id decided, so a later domain can only ever meet ids it drops before it
	 * counts them. It is shared anyway because that equivalence is a property of
	 * *every exit doing its job*, and a future exit that records without deciding
	 * would hand the same id a fresh allowance per domain — the exact 6× inflation
	 * this rule exists to prevent, with the suite still green. A map nothing can
	 * observe is cheap insurance against that.
	 */
	attempts: Map<string, number>;
	/** Per-candidate cap on re-proposals. The global cap arrives as `hasBudget()`. */
	maxRetries: number;
	maxKPIsPerDomain: number;
	llm: LLMClient;
	data: DataIntegration;
	accepted: KPIDefinition[];
	skipped: SkippedKPI[];
	/** Spend one unit of the global budget before the call, and hand it back if the call fails. */
	reserveCall: () => void;
	releaseCall: () => void;
	hasBudget: () => boolean;
}

/** One domain: propose, then re-propose the failures with their reasons. */
async function runDomain(domain: DomainDefinition, deps: DomainDeps): Promise<DomainOutcome> {
	const feedback: OutstandingFailure[] = [];

	for (let round = 1; round <= deps.maxRetries + 1; round += 1) {
		if (!deps.hasBudget()) {
			// The ladder only continues while `feedback` is non-empty, and the outer
			// loop only enters a domain with budget in hand, so this always has
			// something to report and needs no run-level marker of its own.
			abandon(feedback, deps, "the LLM call budget was exhausted", "budget");
			return "budget";
		}
		deps.reserveCall();
		const prompt =
			round === 1
				? proposalPrompt(deps.context.text, domain, {
						maxCandidates: deps.maxKPIsPerDomain,
						existingIds: deps.configured,
					})
				: retryPrompt(feedback, groundingFor(feedback, deps.context), domain);

		let raw: string;
		try {
			raw = await deps.llm.generate(prompt);
		} catch (error) {
			// A transport failure is not a candidate failure: it is reported as its
			// own class, it does not consume a candidate's retry, and it hands back
			// the budget it reserved. A transient 429 must not permanently spend a
			// call, and must not be mistaken for bad SQL. What the outage ended is
			// every candidate the domain had outstanding, and each is reported as
			// `transport` with the cause it had reached — never as a verdict on its SQL.
			deps.releaseCall();
			const reason = `LLM call failed: ${error instanceof Error ? error.message : String(error)}`;
			deps.skipped.push({ kind: "transport", id: null, reason, domain: domain.id });
			abandon(feedback, deps, reason, "transport");
			return "transport";
		}

		const { candidates, malformed } = parseCandidates(raw);
		if (malformed) {
			// Counted under a synthetic id like any other candidate, so a response that
			// stays unusable across every round is one recorded outcome rather than one
			// per round, and the same per-candidate cap decides when to stop asking.
			// Unlike an empty array this one *is* a failure: there is no answer to use.
			const detail = "the response was not a usable JSON object with a `kpis` array";
			const { outstanding } = attempt(deps, UNPARSEABLE, "bad-response", detail);
			if (outstanding) {
				feedback.push({ id: UNPARSEABLE, kind: "bad-response", reason: detail, sql: "" });
				continue;
			}
			return "settled";
		}

		if (candidates.length === 0) {
			// A well-formed object with an empty `kpis` array is a usable answer, and
			// `parseCandidates` already says so; treating it as an unusable one
			// reported a model that correctly proposed nothing as broken, and spent
			// the per-candidate cap doing it. An empty round ends the domain: with
			// nothing outstanding there is nothing to fix, and re-asking is the
			// anchoring-on-its-own-prior-answer failure the card records. With a
			// candidate outstanding, the empty array is the model declining to send a
			// correction — so that candidate is reported under the class that rejected
			// it, with its own cause, and the domain ends.
			if (feedback.length === 0) {
				return "proposed-nothing";
			}
			abandon(feedback, deps, "the model answered with an empty `kpis` array instead of a correction");
			return "empty-replacement";
		}

		feedback.length = 0;

		for (const entry of candidates.slice(0, deps.maxKPIsPerDomain)) {
			const candidateId =
				entry !== null && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
					? (entry as { id: string }).id
					: "(unnamed)";

			// Dedupe by id only, and on the grounds that a clash means the same KPI —
			// not that the file is protected. `write()` overwrites freely. Two
			// differently-named KPIs answering the same question is a different
			// problem, and remains unsolved.
			if (deps.decided.has(candidateId)) {
				if (deps.configured.has(candidateId)) {
					record(deps, "existing-id", candidateId, "existing id", undefined, false);
				}
				continue;
			}

			// Schema first, membership second. A candidate whose `domain` is not even a
			// slug (`""`, `Inventory`) is a fixable mistake the model can be told
			// about; checking membership first would report it as an unknown domain,
			// drop it unretried, and lose the more precise reason. Measured in the
			// slice-5 end-to-end run: 4 of 29 proposed candidates, three malformed.
			const parsed = KPIDefinitionSchema.safeParse(entry);
			if (!parsed.success) {
				const kind = schemaKind(parsed.error.issues);
				const detail = parsed.error.issues.map((i) => `${issuePath(i)}: ${i.message}`).join("; ");
				const { outstanding } = attempt(deps, candidateId, "schema", schemaSkipReason(kind, detail));
				if (outstanding) {
					feedback.push({
						id: candidateId,
						kind: "schema",
						reason: detail,
						sql: String((entry as { sqlQuery?: unknown }).sqlQuery ?? ""),
					});
				}
				continue;
			}

			// Well-formed, but naming a domain this layer does not have. There is no
			// domain to attach the KPI to and `write` enforces the membership, so it
			// cannot be written at all — a skip rather than a retry, and the only
			// producer of this class. (A *missing* domain in the catalogue is a
			// different thing and is not detectable here: `knownDomains` is the
			// catalogue itself, so the earlier loop that looked for a declared domain
			// the catalogue did not have could never fire.)
			if (!deps.knownDomains.has(parsed.data.domain)) {
				record(deps, "unknown-domain", candidateId, `unknown domain: ${parsed.data.domain}`, undefined, false);
				continue;
			}

			const kpi: KPIDefinition = parsed.data;
			const probe = await probeCandidate(deps.data, kpi, deps.context);

			if (probe.verdict === "accepted") {
				deps.accepted.push(kpi);
				deps.decided.add(kpi.id);
				continue;
			}

			const reason =
				probe.verdict === "no-rows"
					? `returns no rows for ${JSON.stringify(probe.bound)}`
					: probe.detail;
			const { outstanding } = attempt(
				deps,
				kpi.id,
				probe.verdict === "no-rows" ? "no-rows" : "complex",
				probe.verdict === "no-rows"
					? `returns no rows: ${reason}`
					: (count) => `dropped as complex after ${count} attempts: ${reason}`,
			);
			if (outstanding) {
				feedback.push({
					id: kpi.id,
					kind: probe.verdict === "no-rows" ? "no-rows" : "complex",
					reason,
					sql: kpi.sqlQuery,
				});
			}
		}

		// Keep going while anything is still outstanding. A candidate accepted in
		// this round does not cancel the failure sitting next to it: returning on an
		// acceptance would abandon a rejected candidate silently, with no record and
		// no retry, which is how a dead KPI disappears from the report without
		// appearing in it.
		if (feedback.length === 0) {
			return "settled";
		}
	}

	// The round ladder ran out with a candidate first proposed in the last round:
	// its per-candidate allowance is untouched, so the run ends it rather than
	// re-asking, and it is reported like any other KPI that was not written.
	abandon(feedback, deps, "the domain's retry rounds ran out before it could be retried");
	return "rounds";
}

/**
 * The targeted grounding a retry carries: the columns of the relations the
 * failures touched, falling back to the whole context when none resolved.
 */
function groundingFor(
	feedback: readonly { id: string; reason: string; sql: string }[],
	context: DataContext,
): string {
	if (feedback.length === 0) {
		return context.text;
	}
	const scope = mergeScopes(feedback.map((item) => scopeQuery(item.sql, context)));
	const targeted = buildRetryContext(scope, context, feedback.map((item) => item.reason));
	return targeted ?? context.text;
}

/**
 * Stamp provenance so a written file records when it came to exist and from which
 * relations. The `sourceTables` are resolved from the KPI's own SQL against the
 * context, so they name tables the data actually has.
 *
 * `certifiedAt` is written as `null`, and it is the only honest value here. This
 * file certifies nothing: a candidate is accepted because its SQL executed and
 * returned rows, which is a weaker property than certification — it cannot catch a
 * filter matching the wrong subset, and the card records the measurement
 * (5,952 rows where the real answer is 5,972). Stamping the same timestamp into
 * both fields asserted, in every file the generator writes, a certification that
 * never happened, in the one artifact whose whole point is to be believed. The
 * field is nullable in the contract precisely so a file can say "not certified";
 * the deterministic certifier that could fill it in is deleted in slice 6.
 */
async function withProvenance(
	configLoader: ConfigLoader,
	kpis: readonly KPIDefinition[],
	context: DataContext,
	now: (() => Date) | undefined,
): Promise<{ written: string[]; failed: { id: string; reason: string }[] }> {
	const timestamp = (now?.() ?? new Date()).toISOString();
	const stamped = kpis.map((kpi) => ({
		...kpi,
		provenance: {
			source: "discovered" as const,
			discoveredAt: timestamp,
			certifiedAt: null,
			sourceTables: scopeQuery(kpi.sqlQuery, context).relations,
		},
	}));
	return configLoader.write(stamped);
}

interface SummaryInput {
	domains: number;
	accepted: number;
	written: number;
	skipped: readonly SkippedKPI[];
	budgetExhausted: boolean;
	silentDomains: readonly string[];
	callCeiling: number;
	maxCalls: number;
	budgetSpent: number;
}

function buildSummary(input: SummaryInput): string {
	const byKind = new Map<SkipKind, number>();
	for (const entry of input.skipped) {
		byKind.set(entry.kind, (byKind.get(entry.kind) ?? 0) + 1);
	}
	const parts = [
		`Generated across ${input.domains} domain(s): ${input.accepted} accepted, ${input.written} written`,
		`${input.skipped.length} skipped (${[...byKind].map(([kind, count]) => `${kind} ${count}`).join(", ") || "none"})`,
	];
	if (input.budgetExhausted) {
		// A truncation that does not state what it lost reads as a complete run with
		// a few failures, and the failure split is then attributed to the prompt when
		// the cause was the budget. So the clause carries the ceiling, the spend and
		// the size of the shortfall, which is what makes the number attributable.
		const shortfall = input.callCeiling - input.budgetSpent;
		// **Run** totals, deliberately: the ceiling is the shared budget's `max` and the
		// worst case is this stage's own rounds, so putting a per-stage spend into a
		// run-level sentence would misattribute another stage's calls to this one.
		parts.push(
			`stopped early: the run's shared LLM call budget (${input.maxCalls}) was exhausted at ` +
				`${input.budgetSpent} call(s) charged across every stage of the run, ${shortfall} short of ` +
				`this stage's worst case of ${input.callCeiling} (${input.domains} domain(s) x rounds), so the ` +
				"domains it never reached are reported as skipped rather than attempted",
		);
	}
	// A model that answered with an empty `kpis` array is not a failure, so it
	// earns no entry in `skipped` — which would otherwise leave a run that proposed
	// nothing reading exactly like a run where everything was rejected and
	// misattributed. Naming the domains is what tells the two apart, and an empty
	// layer is the card's expected cold-start outcome rather than a mystery.
	if (input.silentDomains.length > 0) {
		parts.push(
			`the model proposed no KPI for ${input.silentDomains.length} domain(s): ${input.silentDomains.join(", ")}`,
		);
	}
	return parts.join("; ");
}
