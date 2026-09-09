import { createHash } from "node:crypto";
import type { OperationSpec, ReferenceId } from "./types";
import { OperationError } from "./errors";

/**
 * Canonical JSON serialization with stable property ordering.
 *
 * Canonicalization rules (part of the deterministic-id contract, spec AD-5):
 * - Object keys are sorted lexicographically by code unit (locale-independent).
 * - Array element order is preserved (arrays are semantically ordered).
 * - `undefined` properties are dropped; `null` is preserved.
 * - Non-finite numbers, functions, symbols, and BigInts are rejected.
 */
export function canonicalize(value: unknown): string {
	return serialize(value, "value");
}

function serialize(value: unknown, path: string): string {
	if (value === null) {
		return "null";
	}

	const type = typeof value;

	if (type === "string") {
		return JSON.stringify(value);
	}

	if (type === "number") {
		if (!Number.isFinite(value)) {
			throw new OperationError(`Cannot canonicalize non-finite number at ${path}`);
		}
		return JSON.stringify(value);
	}

	if (type === "boolean") {
		return JSON.stringify(value);
	}

	if (type === "bigint" || type === "function" || type === "symbol" || type === "undefined") {
		throw new OperationError(`Cannot canonicalize value of type ${type} at ${path}`);
	}

	if (Array.isArray(value)) {
		return `[${value.map((item, index) => serialize(item, `${path}[${index}]`)).join(",")}]`;
	}

	const entries = Object.entries(value as Record<string, unknown>)
		.filter(([, item]) => item !== undefined)
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

	return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${serialize(item, `${path}.${key}`)}`).join(",")}}`;
}

/**
 * Derives the deterministic id of a derived reference from its parents and operation.
 *
 * The same parents (in order) plus the same operation always yield the same id, so
 * identical derivations collapse onto an existing reference. Parent order is
 * semantically meaningful (e.g. join direction) and is preserved, not sorted.
 */
export function deriveReferenceId(parents: readonly ReferenceId[], operation: OperationSpec): ReferenceId {
	const canonical = canonicalize({ operation, parents });
	const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 32);
	return `ref_${hash}`;
}
