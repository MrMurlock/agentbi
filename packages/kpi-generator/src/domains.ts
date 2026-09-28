/**
 * Stage A: the domain catalogue.
 *
 * `generateKPIs` **consumes** a catalogue — `get()` at `:367`, `knownDomains` at
 * `:375`, `const domains` at `:389`. This inverts that: the catalogue is output,
 * proposed from the same data the KPIs will be proposed from, so a subagent's
 * responsibility statement is written by someone who has seen the schema.
 *
 * ## Why this runs a ladder at all
 *
 * An earlier draft of the card justified the absence of retries here with "a
 * domain has no SQL, so the ladder has nothing to retry". That was wrong twice
 * over. `runDomain`'s ladder is a **general feedback channel** — `:559` hands
 * `retryPrompt` the failures *with their reasons* — and its inputs merely happen
 * to be SQL failures today. And the deciding argument is an asymmetry, not a
 * mechanism: **Stage B degrades gracefully** when one candidate fails, the other
 * domains still land, and a caller can serve a partial layer. **Stage A does not
 * degrade at all.** Its output is the precondition every other step needs, and
 * one failure is made *permanent* by the log that records the run happened. It is
 * the stage that cannot afford a single un-retried mistake, and the one where a
 * second attempt is cheap relative to being wrong.
 *
 * ## Where transport sits relative to the ladder
 *
 * **Outside it**, following `runDomain`'s own precedent at `:564-573`. A 429 or a
 * dead network is not a statement about the proposal, so re-prompting with it as
 * feedback would teach the model to apologise rather than to fix anything; the
 * reserved call is handed **back**, so an outage costs no budget; and the run ends,
 * because a catalogue that cannot be proposed is a hard failure either way.
 *
 * ## The budget
 *
 * The same `CallBudget` object as Stage B, injected by whoever owns the run. One
 * ladder round is one call and there are at most `maxRetries + 1` of them, so
 * **Stage A's worst case is 3 calls at the shipped `maxRetries: 2`** — which is
 * what makes Stage B's `count × 3` bound `3 + count × 3` rather than
 * `count × 3`. `count: 9` therefore lands exactly on the ceiling of 30, with zero
 * headroom, and a fully-burned run truncates and says so.
 *
 * ## The filesystem
 *
 * This module does not touch it, and `surface.test.ts` is what holds that line: the
 * catalogue's on-disk form belongs to `config`, and a generator that reached past
 * it would be a second writer of a layout no single `writeDomains()` call owns.
 * Everything below arrives as an argument.
 */

import { DomainDefinitionSchema, type DomainDefinition } from "config";
import type { ConfigLoader } from "config";
import type { DataIntegration } from "data-integration";
import { createCallBudget, type CallBudget } from "./budget";
import { buildDataContext } from "./context";
import type { LLMClient } from "./llm";
import { domainProposalPrompt, domainRetryPrompt, parseDomainCandidates } from "./prompt";

/** Mirrors `generate.ts`'s defaults; the two stages are separate entry points. */
const DEFAULTS = {
	maxRetries: 2,
	maxCalls: 30,
	valuesLimit: 25,
	maxValueChars: 65536,
} as const;

/** One entry the catalogue is missing or has got wrong, as a retry is told. */
interface RejectedEntry {
	/** The proposed id, or `""` when the entry named none and could not be filed. */
	id: string;
	reason: string;
}

/** How Stage A ended. Every branch is a **hard failure** except the committed one. */
export type GenerateDomainsOutcome =
	/** A catalogue of exactly `count` entries was committed. */
	| "committed"
	/** A transport failure. Fatal to the run, and budget-free. */
	| "transport"
	/** The ladder ran out with entries still rejected. */
	| "rounds"
	/** The shared budget ran out. */
	| "budget";

export interface GenerateDomainsResult {
	/** The catalogue that was committed, in the order the caller seeded or asked for. */
	written: string[];
	/**
	 * Everything that was rejected and why. **Non-empty is a failure**, and the
	 * caller is expected to treat it as one: a short catalogue is unusable, and the
	 * domain-to-subagent mapping is fixed, so a missing domain is a subagent with no
	 * metrics. `skipped` is complete — every rejected entry appears, however many
	 * rounds it survived.
	 */
	skipped: { id: string; reason: string }[];
	/** True when the response could not be read as a catalogue at all. */
	malformed: boolean;
	/**
	 * Calls **this stage charged** — a delta across this call's boundary, because the
	 * budget is shared and a run total here would be attributed to Stage A's `summary`
	 * by whatever reads `generated.log`. Read the `CallBudget` for the run's own totals.
	 */
	llmCalls: number;
	/** Calls this stage attempted, including every one that failed in transport. */
	llmAttempts: number;
	summary: string;
}

export interface GenerateDomainsOptions {
	data: DataIntegration;
	/**
	 * The loader this stage reads nothing from and writes the catalogue through.
	 * Required rather than optional: writing a catalogue is the entire output, and a
	 * stage that proposed without committing would leave the caller holding a
	 * proposal it has no way to install.
	 */
	configLoader: ConfigLoader;
	llm: LLMClient;
	/**
	 * How many domains the catalogue must hold. This is a **requirement**: a shorter
	 * catalogue is a hard failure, not a smaller layer.
	 */
	count: number;
	/**
	 * Identities to seed, in order. The model fills in the remaining required fields.
	 * Absent means the model proposes the identities too, which is why both shapes
	 * reach the same validator.
	 */
	names?: readonly string[];
	/** The run's budget, shared with every other stage. Built from `maxCalls` if absent. */
	budget?: CallBudget;
	/** Rounds per stage, after the first. Default 2, so 3 attempts. */
	maxRetries?: number;
	/** The cap, used only when no `budget` is injected. Default 30. */
	maxCalls?: number;
	valuesLimit?: number;
	maxValueChars?: number;
}

/**
 * A count the run cannot satisfy, rejected before a single call is made.
 *
 * `min(1)` and `max(9)` are the same bounds `ConfDefinitionSchema` enforces on
 * the file, restated here so a caller that supplies the count directly cannot
 * escape them. The upper bound is a **budget** bound and nothing else: with
 * `maxRetries: 2` and a 30-call ceiling, Stage A's 3 calls leave 27 for Stage B,
 * which is 9 domains × 3 rounds exactly. A tenth domain has nowhere to come from.
 */
const MAX_COUNT = 9;

function buildSummary(input: {
	count: number;
	committed: number;
	rejected: readonly RejectedEntry[];
	outcome: GenerateDomainsOutcome;
	budgetSpent: number;
	budgetMax: number;
	cause?: string;
}): string {
	const head =
		input.outcome === "committed"
			? `Proposed the domain catalogue: ${input.committed} of ${input.count} committed`
			: `Domain catalogue NOT committed: ${input.committed} of ${input.count} written`;
	const parts = [head];
	if (input.rejected.length > 0) {
		const listed = input.rejected.map((entry) => `${entry.id || "(unnamed)"}: ${entry.reason}`).join("; ");
		parts.push(`${input.rejected.length} rejected — ${listed}`);
	}
	if (input.outcome === "transport") {
		parts.push(`the LLM call failed: ${input.cause ?? "unknown cause"}`);
	}
	if (input.outcome === "budget") {
		// Reported, never silent. A short catalogue that does not say why reads as a
		// model that could not do the job, and the cause was the ceiling.
		parts.push(
			`the shared LLM call budget (${input.budgetMax}) was exhausted after ${input.budgetSpent} call(s), ` +
				`so the catalogue was left at ${input.committed} of ${input.count} domain(s)`,
		);
	}
	if (input.outcome === "rounds") {
		parts.push(
			`the retry rounds ran out with ${input.rejected.length} entry(ies) still rejected, so a catalogue of ` +
				`${input.count} could not be assembled`,
		);
	}
	return parts.join("; ");
}

/**
 * Validate one round's answer into as many valid entries as it holds, and every
 * reason the rest is unusable.
 *
 * The count and the seeded names are checked here rather than after, because a
 * short answer is a **failure with a reason**, which is what the ladder can act
 * on — the same channel `runDomain` uses for a candidate the engine rejected.
 * Treating "too few" as a silent pass is what would let an unusable catalogue be
 * committed and read as a complete one.
 */
function validateRound(
	candidates: readonly unknown[],
	count: number,
	names: readonly string[] | undefined,
): { accepted: DomainDefinition[]; rejected: RejectedEntry[] } {
	const accepted: DomainDefinition[] = [];
	const rejected: RejectedEntry[] = [];
	const seen = new Set<string>();

	for (const entry of candidates) {
		const namedId =
			entry !== null && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
				? (entry as { id: string }).id
				: null;
		const label = namedId ?? "(unnamed)";

		const parsed = DomainDefinitionSchema.safeParse(entry);
		if (!parsed.success) {
			const detail = parsed.error.issues
				.map((issue: { path: PropertyKey[]; message: string }) => {
					const path = issue.path.map((segment) => String(segment)).join(".");
					return `${path || "<root>"}: ${issue.message}`;
				})
				.join("; ");
			rejected.push({ id: namedId ?? "", reason: detail });
			continue;
		}
		if (seen.has(parsed.data.id)) {
			// A duplicate id is a collision the commit cannot express — one file per id —
			// so it is rejected rather than silently collapsed to the first.
			rejected.push({ id: parsed.data.id, reason: "duplicate id in the same proposal" });
			continue;
		}
		if (names !== undefined && names.length > 0 && !names.includes(parsed.data.id)) {
			rejected.push({
				id: parsed.data.id,
				reason: `id is not one of the seeded identities (${names.join(", ")})`,
			});
			continue;
		}
		seen.add(parsed.data.id);
		accepted.push(parsed.data);
	}

	if (accepted.length !== count) {
		rejected.push({
			id: "",
			reason:
				`proposed ${accepted.length} usable domain(s) but exactly ${count} are required` +
				(names === undefined || names.length === 0
					? ""
					: `, one for each seeded identity: ${names.join(", ")}`),
		});
	}

	return { accepted, rejected };
}

/**
 * Propose the domain catalogue, and commit it through `ConfigLoader`.
 *
 * The one thing this deliberately does **not** do is degrade. A partial
 * catalogue is not a smaller layer; it is a layer whose fixed subagent mapping has
 * holes, committed to disk and then made permanent by the run log. So the only
 * successful exit is a catalogue of exactly `count` valid entries.
 */
export async function generateDomains(options: GenerateDomainsOptions): Promise<GenerateDomainsResult> {
	const count = options.count;
	const names = options.names;
	const maxRetries = options.maxRetries ?? DEFAULTS.maxRetries;
	const budget: CallBudget = options.budget ?? createCallBudget(options.maxCalls ?? DEFAULTS.maxCalls);
	const valuesLimit = options.valuesLimit ?? DEFAULTS.valuesLimit;
	const maxValueChars = options.maxValueChars ?? DEFAULTS.maxValueChars;

	if (!Number.isInteger(count) || count < 1 || count > MAX_COUNT) {
		// Rejected before anything is built or spent, and the bound is stated rather
		// than left to be discovered as a truncated run.
		const reason = `count must be an integer between 1 and ${MAX_COUNT} (the budget's own bound)`;
		return {
				written: [],
			skipped: [{ id: "", reason }],
			malformed: false,
			llmCalls: 0,
			llmAttempts: 0,
			summary: `Domain catalogue NOT committed: ${reason}`,
		};
	}
	if (names !== undefined && names.length !== 0 && names.length !== count) {
		// A name-length mismatch is a hard failure for the same reason a count mismatch
		// is: the operator asked for a specific partition and would otherwise get a
		// different one, silently.
		const reason = `conf.yaml seeds ${names.length} name(s) but count is ${count}; they must match`;
		return {
				written: [],
			skipped: [{ id: "", reason }],
			malformed: false,
			llmCalls: 0,
			llmAttempts: 0,
			summary: `Domain catalogue NOT committed: ${reason}`,
		};
	}

	// The shared budget is measured as a delta across this stage's boundary, for the
	// same reason `generateKPIs` does it: the two stages share one ceiling, so a
	// per-stage field reporting the run total would attribute the other stage's calls
	// to this one — in the one file an operator is told to read on a permanent failure.
	const spentBefore = budget.spent;
	const attemptsBefore = budget.attempts;

	const context = await buildDataContext(options.data, { valuesLimit, maxValueChars });

	let feedback: RejectedEntry[] = [];
	let malformed = false;
	let outcome: GenerateDomainsOutcome = "rounds";
	let cause: string | undefined;

	for (let round = 1; round <= maxRetries + 1; round += 1) {
		if (!budget.hasBudget()) {
			// Reported as its own outcome, and the charged call from the round that
			// could not happen is never taken.
			outcome = "budget";
			break;
		}
		budget.reserve();
		const prompt =
			round === 1
				? domainProposalPrompt(context.text, names === undefined ? { count } : { count, names })
				: domainRetryPrompt(feedback, context.text, count);

		let raw: string;
		try {
			raw = await options.llm.generate(prompt);
		} catch (error) {
			// Outside the ladder, per `runDomain`'s precedent. The reserved call goes
			// back, so a wrong API key or a dead network costs no budget and cannot
			// make itself permanent by exhausting a ceiling; and the run ends, because
			// re-prompting with a network error as feedback would teach nothing.
			budget.release();
			outcome = "transport";
			cause = error instanceof Error ? error.message : String(error);
			feedback = [{ id: "", reason: `LLM call failed: ${cause}` }];
			break;
		}

		const { candidates, malformed: unusable } = parseDomainCandidates(raw);
		if (unusable) {
			malformed = true;
			// Counted as a failure with a reason, so the ladder has something to act on
			// and the cap on it is the same per-run round cap.
			feedback = [{ id: "", reason: "the response was not a usable JSON object with a `domains` array" }];
			continue;
		}

		const { accepted, rejected } = validateRound(candidates, count, names);
		feedback = rejected;
		if (rejected.length === 0) {
			outcome = "committed";
			const writeResult = await options.configLoader.writeDomains(accepted);
			if (writeResult.failed.length > 0) {
				// `writeDomains` has no partially-committed outcome of its own, so this
				// is unreachable today — and it is checked rather than assumed, because
				// the alternative is reporting a catalogue that is not on disk.
				outcome = "rounds";
				feedback = writeResult.failed.map((entry) => ({ id: entry.id, reason: entry.reason }));
				break;
			}
			return {
						written: writeResult.written,
				skipped: [],
				malformed: false,
				llmCalls: budget.spent,
				llmAttempts: budget.attempts,
				summary: buildSummary({
					count,
					committed: writeResult.written.length,
					rejected: [],
					outcome,
					budgetSpent: budget.spent,
					budgetMax: budget.max,
				}),
			};
		}
	}

	return {
		written: [],
		skipped: feedback,
		malformed,
		llmCalls: budget.spent - spentBefore,
		llmAttempts: budget.attempts - attemptsBefore,
		summary: buildSummary({
			count,
			committed: 0,
			rejected: feedback,
			outcome,
			budgetSpent: budget.spent,
			budgetMax: budget.max,
			cause,
		}),
	};
}
