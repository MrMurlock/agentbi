/**
 * The runtime half of KPI parameter discipline: a per-KPI zod bag, validated
 * against the KPI's *declared* parameters, defaults applied after validation,
 * and values handed to the engine as bound parameters only.
 *
 * This rebuilds the deleted `ParameterSubstitution`'s guarantees for the tool
 * surface, minus everything the binder export now owns: there is no SQL text
 * step here and no positional-index arithmetic — `coerceParameters` returns a
 * plain `Record<string, unknown>` and `bindNamedParameters` (**the** package
 * binder) turns named placeholders into positional binds. Injection prevention
 * is structural from that point on: no value of this record can appear in the
 * statement, because nothing here ever writes SQL.
 *
 * The failure contract is the canonical table in `errors.ts`: an unknown or
 * missing declared key is the expectation row; a value of the wrong shape, or an
 * enum value outside the KPI's declared `values`, is the per-parameter row named
 * with the KPI's visibility of it.
 */

import { z } from "zod";
import type { KPIDefinition, KPIParameter } from "config";
import { ToolInputParsingError, enumParameterError, kpiExpectationError } from "./errors";

const dateLike = z.union([z.string(), z.number()]);

/**
 * One declared parameter's zod schema, for the *shape* the tool accepts. The
 * mapping mirrors the old substitution engine's acceptance, narrowed to what a
 * JSON tool call can carry: dates as strings or numbers (ISO strings pass
 * through as-is; the engine does the parsing), a range as `{ start, end }`.
 */
function parameterSchema(parameter: KPIParameter): z.ZodTypeAny {
	switch (parameter.type) {
		case "string":
			return z.string();
		case "number":
			return z.number();
		case "boolean":
			return z.boolean();
		case "date":
			return dateLike;
		case "dateRange":
			return z.object({ start: dateLike, end: dateLike }).strict();
		case "array":
			return z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]));
		case "enum": {
			const values = parameter.values ?? [];
			// The row is errors.ts's: composed once here as the schema's own refine
			// message, so the membership failure surfaces the canonical string
			// verbatim and this file never restates it.
			return z.string().refine((value) => values.includes(value), {
				message: enumParameterError(parameter.name, values).message,
			});
		}
	}
}

/** The zod bag for one KPI's declared parameters, `strict()` so a typo never passes silently. */
function bagSchema(kpi: KPIDefinition): z.ZodTypeAny {
	const shape: Record<string, z.ZodTypeAny> = {};
	for (const parameter of kpi.parameters ?? []) {
		shape[parameter.name] = parameterSchema(parameter);
	}
	// `strict()` rejects unknown keys; the tool's own pre-check converts those into
	// the canonical expectation row, so the strict error is belt-and-braces.
	return z.object(shape).strict();
}

/**
 * Validate one KPI's supplied parameter values, and return the complete value
 * record to bind: supplied keys that declare themselves, defaults filled after
 * validation for absent optional parameters.
 *
 * **Every failure is a canonical row.** A key the KPI does not declare — and a
 * required key that is absent — are the expectation row (whole bag + supplied
 * keys); a wrong-shaped value or an out-of-set enum is the per-parameter row
 * zod's issue path names. A KPI that declares nothing accepts no keys at all: a
 * supplied one is a typo wearing this KPI's clothes.
 */
export function coerceParameters(
	kpi: KPIDefinition,
	supplied: Record<string, unknown> | undefined,
): Record<string, unknown> {
	const declared = kpi.parameters ?? [];
	const suppliedKeys = supplied === undefined ? [] : Object.keys(supplied);
	const declaredNames = new Set(declared.map((parameter) => parameter.name));

	const undeclared = suppliedKeys.filter((key) => !declaredNames.has(key));
	if (undeclared.length > 0) {
		throw kpiExpectationError(kpi.id, declared, suppliedKeys.sort());
	}

	const defaultsFilled: Record<string, unknown> = { ...(supplied ?? {}) };
	for (const parameter of declared) {
		if (defaultsFilled[parameter.name] === undefined && parameter.default !== undefined) {
			defaultsFilled[parameter.name] = parameter.default;
		}
	}
	// A still-absent required key (after defaults) is the expectation row, not a
	// zod complaint — the bag is what the agent needs to re-read. Decided here,
	// against the parsed input, and not inferred back out of zod's report.
	const stillMissing = declared.filter(
		(parameter) => parameter.required === true && defaultsFilled[parameter.name] === undefined,
	);
	if (stillMissing.length > 0) {
		throw kpiExpectationError(kpi.id, declared, suppliedKeys.sort());
	}

	const parsed = bagSchema(kpi).safeParse(defaultsFilled);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		if (issue === undefined) {
			throw kpiExpectationError(kpi.id, declared, suppliedKeys.sort());
		}
		// The enum row is authored by this module's own enum schema message, so it
		// surfaces verbatim; everything else names the field and the shape the
		// KPI declared. A union's own message is opaque ("Invalid input"), so a
		// wrong value in one speaks through its first member's receipt.
		const message = issue.message.startsWith("Parameter '")
			? issue.message
			: `Parameter '${issue.path.join(".")}': ${issueText(issue)}`;
		throw new ToolInputParsingError(message, { cause: parsed.error });
	}

	// A `dateRange` reaches the engine as ONE value under its own name — the
	// object itself, passed through untouched, which is what the deleted
	// `ParameterSubstitution` handed the driver. No committed fixture declares a
	// dateRange parameter, and DuckDB's codec does not accept an object here; real
	// expansion into two bound scalars is a later-slice decision on top of this one.
	return parsed.data as Record<string, unknown>;
}

/** The issue's most specific message: a union failure reads through its first member. */
function issueText(issue: z.ZodIssue): string {
	if (issue.code === "invalid_union") {
		const groups = (issue as unknown as { errors?: { message?: string }[][] }).errors;
		const first = groups?.[0]?.[0]?.message;
		if (typeof first === "string") {
			return first;
		}
	}
	return issue.message;
}

/** The declared parameter bag, in declaration order — the surface `list_kpis` shows agents. */
export function declaredParameters(kpi: KPIDefinition): KPIParameter[] {
	return kpi.parameters ?? [];
}
