/**
 * Offline pilot gate (slice 4).
 *
 * Runs the real model against the real data context, six domain prompts, bounded
 * retries, and **no writes**. Its whole value is the *reason* candidates fail,
 * split by kind, because a `ran: true, written: 0` outcome later cannot be
 * attributed between a bad prompt and a broken write path unless this number
 * already exists.
 *
 * Usage: bun scripts/run-pilot.ts [--db <path>] [--model <id>] [--max-calls N]
 *                                  [--verbose] [--no-dialect-note]
 *
 * Needs `OPENCODE_API_KEY` and a DuckDB database. It does not need ChromaDB, and
 * it never initialises the full service.
 *
 * **Two things about this harness that a reader must not take for a rehearsal of
 * the shipped generator.**
 *
 * 1. *The retry ladder here is not the shipped one.* At `:389` a round ends as
 *    soon as anything was accepted, which the generator deliberately stopped
 *    doing: returning on an acceptance abandons a rejected candidate sitting next
 *    to it with no record and no retry. The divergence is **kept on purpose** —
 *    changing it would change what the gate measures, and the gate's numbers are
 *    the card's evidence. But a future pilot run is a measurement of the prompt,
 *    not a rehearsal of `generateKPIs`'s retry path, and must not be cited as one.
 * 2. *Every size printed here is a byte count* (`Buffer.byteLength`), and the
 *    card's `24,948` / `2,121` / `2,600` are **characters**: the accented Spanish
 *    domain text makes the difference, 24,948 chars is 25,032 B for
 *    `abastecimiento`. The retry *ratio* between character counts is still a valid
 *    ratio, so the card's reduction figure stands; what does not stand is reading
 *    a byte ratio off it. The context line was always a true byte count and is
 *    unchanged.
 */

import { ConfigLoader, KPIDefinitionSchema, type DomainDefinition, type KPIDefinition } from "config";
import { DataIntegration } from "data-integration";
import {
	buildDataContext,
	buildRetryContext,
	createSessionId,
	createZenClient,
	engineCause,
	parseCandidates,
	probeCandidate as probeAgainstData,
	proposalPrompt,
	retryPrompt,
	scopeQuery,
	verificationParameters,
	type DataContext,
	type LLMClient,
} from "../src/index";

/* -------------------------------------------------------------------------- */
/* Why each candidate is counted where it is                                   */
/* -------------------------------------------------------------------------- */

/**
 * The split the gate exists to expose. `id-format` is separated from every other
 * schema failure because it is a live design input: if ids are commonly
 * malformed, the hard slug reject should be revisited in favour of normalizing
 * them, and that decision cannot be made from a single merged counter.
 */
type RejectionReason =
	| "id-format"
	| "enum-values"
	| "other-schema"
	| "sql-error"
	| "no-rows"
	| "bad-response"
	| "transport";

const REASON_LABEL: Record<RejectionReason, string> = {
	"id-format": "id not a readable slug",
	"enum-values": "enum parameter without values",
	"other-schema": "other schema violation",
	"sql-error": "SQL did not execute",
	"no-rows": "SQL executed but returned no rows",
	"bad-response": "response was not usable JSON",
	transport: "LLM call failed or budget exhausted",
};

interface Attempt {
	domain: string;
	candidateId: string | null;
	accepted: boolean;
	reason: RejectionReason | null;
	detail: string;
	round: number;
	sql?: string;
	bound?: Record<string, unknown>;
	/** Relations and columns the candidate referenced, for the invention check. */
	referenced?: { table: string; column: string }[];
	invented?: string[];
}

interface DomainResult {
	domain: string;
	proposed: number;
	accepted: number;
}

/* -------------------------------------------------------------------------- */
/* Prompt                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The DuckDB dialect note.
 *
 * Added because the previous model family wrote SQLite/Postgres SQL: three of its
 * five SQL failures were `strftime('%Y-%m', <varchar>)` — a function that exists
 * in DuckDB but takes a TIMESTAMP, not a string — and `JULIANDAY`, which does not
 * exist in DuckDB at all. The context already names the columns and their types;
 * what it cannot say is which SQL the engine will accept.
 *
 * The third clause is there because this model family then failed the same way
 * in a place the first two clauses did not cover: it cast the *parameter* to
 * TIMESTAMP and compared a VARCHAR column against it, which DuckDB refuses. Every
 * date column in this corpus is VARCHAR, so every comparison needs the column
 * cast. Twelve of its sixteen SQL failures were exactly that.
 */
function classifySchemaFailure(issues: { path: PropertyKey[]; message: string }[]): RejectionReason {
	const at = (field: string) => issues.some((issue) => issue.path[0] === field);
	if (at("id") || at("domain")) {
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

/** The dialect failures worth counting separately, because they are prompt bugs not schema bugs. */
function dialectDetail(detail: string): string {
	if (/strftime|julianday|datediff|ifnull|ilike|now\(\)|sqlite|function with name/i.test(detail)) {
		return "dialect";
	}
	if (/Binder Error|Catalog Error|Parser Error|not exist|no such column|does not exist/i.test(detail)) {
		return "schema-or-name";
	}
	return "other-sql";
}

/* -------------------------------------------------------------------------- */
/* Retry grounding                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The targeted context a retry carries.
 *
 * Scoped to the relations the failed SQL actually reads, and to the columns the
 * engine's message names. Returns the full context text when nothing could be
 * resolved, which the caller detects by identity.
 */
function retryGrounding(
	failedSql: readonly string[],
	context: DataContext,
	engineMessages: readonly string[],
): string {
	if (failedSql.length === 0) {
		return context.text;
	}
	const relations: string[] = [];
	const aliases = new Map<string, string>();
	const ctes = new Set<string>();
	const missing: { table: string; column: string }[] = [];
	for (const sql of failedSql) {
		const scope = scopeQuery(sql, context);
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
	const targeted = buildRetryContext({ relations, aliases, ctes, missing }, context, engineMessages);
	return targeted ?? context.text;
}

/* -------------------------------------------------------------------------- */
/* Parameter binding and the invention check                                    */
/* -------------------------------------------------------------------------- */

/**
 * Did the candidate reference a relation or column the data does not have?
 *
 * Delegated to `scopeQuery`, the single resolver, so this and the retry grounding
 * cannot disagree about what the SQL touches. The engine's own `Binder Error` /
 * `Catalog Error` stays the authoritative signal; this is the cheap pre-check
 * that runs before the probe.
 */
function inventionCheck(
	kpi: KPIDefinition,
	context: DataContext,
): { referenced: { table: string; column: string }[]; invented: string[] } {
	const scope = scopeQuery(kpi.sqlQuery, context);
	const invented = [
		...(scope.relations.length === 0 && /\bfrom\s+[A-Za-z_]/i.test(kpi.sqlQuery) ? ["unresolved relation"] : []),
		...scope.missing.map((entry) => `column ${entry.table}.${entry.column}`),
	];
	return { referenced: scope.relations.map((table) => ({ table, column: "*" })), invented };
}

/* -------------------------------------------------------------------------- */
/* The acceptance bar                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The acceptance bar, as the pilot counts it.
 *
 * The bar itself — bind real parameters from the data, execute, require
 * `rowCount > 0` — is the library's, so the gate and the generator cannot drift
 * apart. What this adds is the pilot's own tally vocabulary on top of its verdict.
 */
async function probeCandidate(
	data: DataIntegration,
	kpi: KPIDefinition,
	context: DataContext,
): Promise<{ ok: boolean; reason: RejectionReason | null; detail: string; bound: Record<string, unknown> }> {
	const probe = await probeAgainstData(data, kpi, context);
	return {
		ok: probe.verdict === "accepted",
		reason: probe.verdict === "accepted" ? null : probe.verdict,
		detail: probe.detail,
		bound: probe.bound,
	};
}

/* -------------------------------------------------------------------------- */
/* The gate                                                                     */
/* -------------------------------------------------------------------------- */

interface PilotOptions {
	dbPath: string;
	model: string;
	maxCalls: number;
	maxCandidates: number;
	valuesLimit: number;
	maxValueChars: number;
	configPath: string;
	verbose: boolean;
	dialectNote: boolean;
}

async function runPilot(options: PilotOptions): Promise<void> {
	// One session per run. Created here, passed to one client, and that client
	// makes every call of the run — including every retry — with the same id. A
	// second run gets a different one. Pinned by src/__tests__/llm.test.ts.
	const sessionId = createSessionId();
	const llm: LLMClient = createZenClient({ model: options.model, sessionId });

	const data = new DataIntegration({
		config: { structured: { databasePath: options.dbPath, threads: 2 } },
	});
	await data.initialize();
	let operations = 0;

	const { domains } = await new ConfigLoader(options.configPath).get();

	const contextStart = performance.now();
	const context = await buildDataContext(data, {
		valuesLimit: options.valuesLimit,
		maxValueChars: options.maxValueChars,
	});
	const contextMs = performance.now() - contextStart;
	operations += 1 + context.stats.references;

	console.log("=".repeat(78));
	console.log("PILOT GATE — offline, no writes");
	console.log("=".repeat(78));
	console.log(`model            : ${options.model}`);
	console.log(`session          : ${sessionId} (one per run; every retry reuses it)`);
	console.log(`database         : ${options.dbPath}`);
	console.log(`domains          : ${domains.length} (${domains.map((d) => d.id).join(", ")})`);
	console.log(
		`context          : ${context.stats.bytes} B, built in ${Math.round(contextMs)} ms, ` +
			`${context.stats.references} relations / ${context.stats.columns} columns / ${context.stats.columnsWithValues} with value sets`,
	);
	console.log(`dialect note     : ${options.dialectNote ? "present" : "ABSENT (diagnostic run)"}`);
	console.log(`facade operations: ${operations}   implied SQL: ${context.stats.catalogStatements + context.stats.describeStatements}`);
	console.log("");

	const attempts: Attempt[] = [];
	const results: DomainResult[] = [];
	/** The pilot's round for each call, parallel to `llm.calls`. */
	const rounds: number[] = [];
	let calls = 0;
	const started = performance.now();

	for (const domain of domains) {
		let accepted = 0;
		let proposed = 0;
		const feedback: { id: string; reason: string }[] = [];
		// What the next retry must be able to see: the relations the failed
		// candidates touched, and the engine's own words about them.
		const rejectedSql: string[] = [];
		const engineMessages: string[] = [];
		let groundingWasFull = false;
		const maxRounds = 3;

		for (let round = 1; round <= maxRounds; round += 1) {
			if (calls >= options.maxCalls) {
				attempts.push({
					domain: domain.id, candidateId: null, accepted: false, reason: "transport",
					detail: "call budget exhausted", round,
				});
				break;
			}
			calls += 1;
			rounds.push(round);
			let prompt: string;
			let grounding: string | undefined;
			if (round === 1) {
				// The context goes out once, in the first call of the session.
				prompt = proposalPrompt(context.text, domain, {
					maxCandidates: options.maxCandidates,
					dialectNote: options.dialectNote,
				});
			} else {
				// A retry carries the columns of the relations the failures touched, and
				// falls back to the whole context when no relation could be resolved.
				grounding = retryGrounding(rejectedSql, context, engineMessages);
				groundingWasFull = grounding === context.text;
				prompt = retryPrompt(feedback, grounding ?? context.text, domain);
			}
			const promptBytes = Buffer.byteLength(prompt, "utf-8");

			let raw: string;
			try {
				raw = await llm.generate(prompt);
			} catch (error) {
				attempts.push({
					domain: domain.id, candidateId: null, accepted: false, reason: "transport",
					detail: engineCause(error), round,
				});
				break;
			}
			const usage = llm.calls[calls - 1]?.usage;
			if (options.verbose) {
				console.log(
					`  call ${String(calls).padStart(2)} ${domain.id.padEnd(15)} r${round} ` +
						`sent ${String(promptBytes).padStart(6)} B` +
						(usage === undefined ? "  usage: (none reported)" : `  in ${usage.promptTokens} / out ${usage.completionTokens} tokens`),
				);
			}

			const { candidates, malformed } = parseCandidates(raw);
			if (malformed || candidates.length === 0) {
				attempts.push({
					domain: domain.id, candidateId: null, accepted: false, reason: "bad-response",
					detail: raw.slice(0, 160), round,
				});
				feedback.push({ id: "(unparseable)", reason: "the response was not a JSON object with a `kpis` array" });
				continue;
			}

			for (const entry of candidates.slice(0, options.maxCandidates)) {
				proposed += 1;
				const candidateId =
					entry !== null && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
						? (entry as { id: string }).id
						: null;
				const parsed = KPIDefinitionSchema.safeParse(entry);
				if (!parsed.success) {
					const reason = classifySchemaFailure(parsed.error.issues);
					const detail = parsed.error.issues.map((i) => `${issuePath(i)}: ${i.message}`).join("; ");
					attempts.push({ domain: domain.id, candidateId, accepted: false, reason, detail, round });
					feedback.push({ id: candidateId ?? "(unnamed)", reason: detail });
					continue;
				}
				const kpi: KPIDefinition = parsed.data;
				const probe = await probeCandidate(data, kpi, context);
				const invention = inventionCheck(kpi, context);
				attempts.push({
					domain: domain.id, candidateId: kpi.id, accepted: probe.ok, reason: probe.reason,
					detail: probe.detail, round, sql: kpi.sqlQuery, bound: probe.bound,
					referenced: invention.referenced, invented: invention.invented,
				});
				if (options.verbose && !probe.ok) {
					console.log(`    rejected ${kpi.id} [${probe.reason}/${dialectDetail(probe.detail)}]`);
					console.log(`      ${probe.detail.slice(0, 200)}`);
					console.log(`      sql: ${kpi.sqlQuery.replace(/\s+/g, " ").slice(0, 200)}`);
					console.log(`      bound: ${JSON.stringify(probe.bound)}`);
				}
				if (probe.ok) {
					accepted += 1;
				} else {
					feedback.push({ id: kpi.id, reason: probe.detail });
					rejectedSql.push(kpi.sqlQuery);
					engineMessages.push(probe.detail);
				}
			}

			if (accepted > 0 || feedback.length === 0) {
				break;
			}
		}

		results.push({ domain: domain.id, proposed, accepted });
		console.log(`${domain.id.padEnd(16)} proposed ${String(proposed).padStart(2)}  accepted ${String(accepted).padStart(2)}`);
	}

	const wallMs = performance.now() - started;
	const byReason = new Map<RejectionReason, number>();
	const round1ByReason = new Map<RejectionReason, number>();
	const sqlKinds = new Map<string, number>();
	const invented = new Set<string>();
	for (const attempt of attempts) {
		for (const name of attempt.invented ?? []) {
			invented.add(`${attempt.domain}: ${name}`);
		}
		if (attempt.accepted || attempt.reason === null) {
			continue;
		}
		byReason.set(attempt.reason, (byReason.get(attempt.reason) ?? 0) + 1);
		if (attempt.round === 1) {
			round1ByReason.set(attempt.reason, (round1ByReason.get(attempt.reason) ?? 0) + 1);
		}
		if (attempt.reason === "sql-error") {
			const kind = dialectDetail(attempt.detail);
			sqlKinds.set(kind, (sqlKinds.get(kind) ?? 0) + 1);
		}
	}

	const proposedTotal = results.reduce((n, r) => n + r.proposed, 0);
	const acceptedTotal = results.reduce((n, r) => n + r.accepted, 0);
	const round1 = attempts.filter((a) => a.round === 1);
	const round1Accepted = round1.filter((a) => a.accepted).length;
	const retries = attempts.filter((a) => a.round > 1);

	console.log("");
	console.log("-".repeat(78));
	console.log(`LLM calls          : ${calls} / ${options.maxCalls} budget, ${(wallMs / 1000).toFixed(1)} s wall`);
	const firstCall = llm.calls[0];
	const firstUsage = llm.calls[0]?.usage;
	const retryIndex = rounds.findIndex((round) => round > 1);
	const retryUsage = retryIndex === -1 ? undefined : llm.calls[retryIndex]?.usage;
	if (firstCall === undefined) {
		console.log("token accounting   : unavailable (no calls made)");
	} else {
		console.log(
			`tokens, first call : ${firstUsage === undefined ? "unavailable" : `${firstUsage.promptTokens} in / ${firstUsage.completionTokens} out`}` +
				`  (sent ${Buffer.byteLength(firstCall.prompt, "utf-8")} B of prompt)`,
		);
		console.log(
			`tokens, a retry    : ${retryIndex === -1
				? "no retry was needed, so none measured"
				: retryUsage === undefined
					? "unavailable (the retry reported no usage)"
					: `${retryUsage.promptTokens} in / ${retryUsage.completionTokens} out (sent ${Buffer.byteLength(llm.calls[retryIndex]?.prompt ?? "", "utf-8")} B of prompt)`}`,
		);
		const reported = llm.calls.filter((c) => c.usage !== undefined);
		if (reported.length > 0) {
			const totalIn = reported.reduce((n, c) => n + (c.usage?.promptTokens ?? 0), 0);
			const totalOut = reported.reduce((n, c) => n + (c.usage?.completionTokens ?? 0), 0);
			console.log(`tokens, all calls  : ${totalIn} in / ${totalOut} out across ${reported.length} reporting call(s)`);
		}
	}
	console.log(`data operations    : ${operations} facade calls`);
	console.log(`candidates proposed: ${proposedTotal}   accepted: ${acceptedTotal}`);
	console.log(
		`round 1 survival   : ${round1Accepted}/${round1.length} = ` +
			`${round1.length === 0 ? "n/a" : Math.round((round1Accepted / round1.length) * 100)}%`,
	);
	console.log(`retries            : ${retries.length} candidate(s) re-proposed across ${calls - domains.length} retry call(s)`);
	console.log("");
	console.log("round 1 failures by reason:");
	for (const reason of Object.keys(REASON_LABEL) as RejectionReason[]) {
		const count = round1ByReason.get(reason) ?? 0;
		if (count > 0) {
			console.log(`  ${REASON_LABEL[reason].padEnd(34)} ${count}`);
		}
	}
	console.log("");
	console.log("SQL failures by kind (all rounds):");
	for (const [kind, count] of sqlKinds) {
		console.log(`  ${kind.padEnd(34)} ${count}`);
	}
	console.log("");
	console.log(`invented relations/columns: ${invented.size === 0 ? "none" : invented.size}`);
	for (const name of [...invented].slice(0, 10)) {
		console.log(`  ${name}`);
	}
	console.log("-".repeat(78));
}

/* -------------------------------------------------------------------------- */

function argOf(name: string, fallback: string): string {
	const index = process.argv.indexOf(`--${name}`);
	return index === -1 ? fallback : (process.argv[index + 1] ?? fallback);
}

const repoRoot = new URL("../../..", import.meta.url).pathname;
await runPilot({
	dbPath: argOf("db", "/tmp/opencode/opsdb/bi.db"),
	model: argOf("model", "mimo-v2.5"),
	maxCalls: Number(argOf("max-calls", "30")),
	maxCandidates: Number(argOf("max-candidates", "5")),
	valuesLimit: Number(argOf("values-limit", "25")),
	maxValueChars: Number(argOf("max-value-chars", "65536")),
	configPath: argOf("config", `${repoRoot}apps/server/config/kpis`),
	verbose: process.argv.includes("--verbose"),
	dialectNote: !process.argv.includes("--no-dialect-note"),
});
