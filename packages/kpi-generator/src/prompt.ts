/**
 * The prompt.
 *
 * This is the text the pilot measured. It is here, in the library, rather than in
 * the pilot harness, because a generator that ships a *different* prompt from the
 * one that was measured would make the pilot's 70/90/97% meaningless. The
 * harness imports these functions; it does not own them.
 */

import {
	OUTPUT_FORMATS,
	PARAMETER_TYPES,
	VISUALIZATION_TYPES,
	type DomainDefinition,
} from "config";

/** The fixed vocabularies, taken from the contract so they cannot drift from it. */
export const VOCABULARY = {
	formats: [...OUTPUT_FORMATS],
	visualizations: [...VISUALIZATION_TYPES],
	parameterTypes: [...PARAMETER_TYPES],
} as const;

export type Vocabulary = {
	readonly formats: readonly string[];
	readonly visualizations: readonly string[];
	readonly parameterTypes: readonly string[];
};

/**
 * The DuckDB dialect note. Permanent, and **necessary but not sufficient**.
 *
 * Two model families needed it, and the second needed a clause the first did
 * not: `mimo-v2.5` first failed on `strftime`/`JULIANDAY`, and after the first
 * two clauses were added it failed on comparisons instead — casting the
 * *parameter* to TIMESTAMP against a VARCHAR column, which DuckDB refuses. All
 * twelve of those failures went to zero when the third clause was added.
 *
 * It does not close the gap. In a later run the same model wrote
 * `date_trunc('month', <varchar>)` again with the note present, so adherence is
 * unstable rather than solved, and the note is a large part of why survival sits
 * where it does rather than a guarantee that it cannot fall.
 */
export const DIALECT_NOTE = [
	"The SQL runs on DuckDB, not on SQLite, MySQL or Postgres:",
	"- Date bucketing: use strftime(TIMESTAMP '1970-01-01', CAST(col AS TIMESTAMP)) or date_trunc('month', CAST(col AS TIMESTAMP)).",
	"  Never call strftime with a bare VARCHAR column; DuckDB has no strftime(VARCHAR) overload.",
	"- Date comparisons: the date columns here are VARCHAR, so cast the COLUMN, never the parameter:",
	"  WHERE CAST(col AS TIMESTAMP) >= :start_date AND CAST(col AS TIMESTAMP) <= :end_date.",
	"  Casting the placeholder instead (col >= CAST(:p AS TIMESTAMP)) fails: VARCHAR cannot be compared to TIMESTAMP.",
	"- Date differences: there is no JULIANDAY and no DATEDIFF in the SQLite form.",
	"  Use date_diff('day', CAST(a AS TIMESTAMP), CAST(b AS TIMESTAMP)) or (CAST(a AS TIMESTAMP) - CAST(b AS TIMESTAMP)).",
	"- No ILIKE, no IFNULL (use coalesce), no NOW() (use current_timestamp).",
].join("\n");

export interface ProposalPromptOptions {
	maxCandidates?: number;
	dialectNote?: boolean;
	/**
	 * Ids already configured, which must not appear in the prompt: a clash means
	 * the same KPI, and re-proposing one wastes a candidate slot on something that
	 * is already decided.
	 */
	existingIds?: ReadonlySet<string>;
}

function buildConstraints(
	domain: DomainDefinition,
	maxCandidates: number,
	vocabulary: Vocabulary,
	dialectNote: boolean,
): string {
	return [
		"Hard constraints:",
		`- The KPI belongs to domain "${domain.id}" (${domain.name}). Responsibility: ${domain.responsibility}`,
		"- Use only the tables and columns listed above, exactly as named. Never invent tables or columns.",
		"- SQL must be a single read-only SELECT statement (WITH is allowed). Never mutate data.",
		"- Parameter placeholders must use the :param style. Never use ?, $1 or literal user input.",
		"- Declare every :param placeholder in parameters, and use every declared parameter in the SQL.",
		`- outputFormat must be exactly one of: ${vocabulary.formats.join(", ")}.`,
		`- visualizationType must be exactly one of: ${vocabulary.visualizations.join(", ")}.`,
		`- Parameter type must be exactly one of: ${vocabulary.parameterTypes.join(", ")}.`,
		"- An enum parameter requires a non-empty values list drawn from the observed enum values.",
		...(dialectNote ? ["", DIALECT_NOTE] : []),
		`- Propose at most ${maxCandidates} distinct KPI(s) for this domain.`,
		"- confidence is an advisory number between 0 and 1.",
	].join("\n");
}

export function buildOutputInstructions(domain: DomainDefinition): string {
	return [
		"Return ONLY a JSON object (no prose, no markdown fences) shaped exactly like:",
		"{",
		'  "kpis": [',
		"    {",
		'      "id": "snake_case_unique_id",',
		`      "domain": "${domain.id}",`,
		'      "name": "Human readable KPI name",',
		'      "description": "What the KPI measures and why it matters",',
		'      "sqlQuery": "SELECT ... WHERE column = :param",',
		'      "parameters": [ { "name": "param", "type": "enum", "required": true, "values": ["A", "B"] } ],',
		'      "outputFormat": "timeSeries",',
		'      "visualizationType": "line",',
		'      "unit": "$",',
		'      "higherIsBetter": true,',
		'      "tags": ["domain-tag"],',
		'      "confidence": 0.8',
		"    }",
		"  ]",
		"}",
	].join("\n");
}

export function proposalPrompt(
	context: string,
	domain: DomainDefinition,
	options: ProposalPromptOptions = {},
	vocabulary: Vocabulary = VOCABULARY,
): string {
	const maxCandidates = options.maxCandidates ?? 5;
	const existing = [...(options.existingIds ?? new Set<string>())];
	return [
		`You are a BI metric designer for the "${domain.id}" subagent.`,
		`Responsibility question: ${domain.responsibility}`,
		`Domain description: ${domain.description}`,
		...existing.map((id) => `- Already configured, do not re-propose: ${id}`),
		...(existing.length > 0 ? ["Do not propose a KPI whose id is on that list: a name clash means it is the same KPI."] : []),
		"",
		"Semantic knowledge map of the available operational data:",
		context,
		"",
		buildConstraints(domain, maxCandidates, vocabulary, options.dialectNote ?? true),
		"",
		`Propose up to ${maxCandidates} high-value KPI(s) that answer the responsibility question.`,
		"",
		buildOutputInstructions(domain),
	].join("\n");
}

/**
 * The retry prompt, and what a retry carries.
 *
 * The provider session means the enriched context does **not** have to be
 * re-sent — and when it was dropped entirely, the model anchored on its previous
 * answer instead of revising: in one pilot run both retries re-proposed the same
 * ids with the same `unit_price` error. So a retry carries the *targeted*
 * context: the columns of the relations the failed candidates touched, and the
 * value set of any column the engine's message names. Measured 1,131 B of
 * grounding, 2,600 B of prompt, 852 input tokens, against a first call's 24,948 B
 * and 11,654 tokens.
 *
 * When no relation can be resolved the full context goes back, because a blind
 * retry is the failure being fixed.
 */
export function retryPrompt(
	rejected: { id: string; reason: string }[],
	grounding: string,
	domain: DomainDefinition,
): string {
	return [
		"Those candidates failed. Fix them, changing the SQL rather than re-sending it.",
		"",
		...rejected.map((item) => `- id "${item.id}": ${item.reason}`),
		"",
		grounding,
		"",
		"Return corrected replacement(s) with the SAME id(s), using only the columns listed above and valid :param SQL.",
		"",
		buildOutputInstructions(domain),
	].join("\n");
}

/**
 * JSON arrives wrapped in ```json fences, from every model tried. The fences are
 * stripped rather than assumed away, and anything unparseable is reported rather
 * than treated as an empty proposal.
 */
export function parseCandidates(raw: string): { candidates: unknown[]; malformed: boolean } {
	const trimmed = raw
		.trim()
		.replace(/^```(?:json)?\s*/i, "")
		.replace(/\s*```$/, "")
		.trim();
	const start = trimmed.indexOf("{");
	const end = trimmed.lastIndexOf("}");
	if (start === -1 || end === -1) {
		return { candidates: [], malformed: true };
	}
	try {
		const parsed = JSON.parse(trimmed.slice(start, end + 1)) as { kpis?: unknown };
		return {
			candidates: Array.isArray(parsed.kpis) ? parsed.kpis : [],
			malformed: !Array.isArray(parsed.kpis),
		};
	} catch {
		return { candidates: [], malformed: true };
	}
}
