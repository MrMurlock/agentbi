import { describe, expect, test } from "bun:test";
import {
	DataIntegrationError,
	IngestionError,
	InitializationError,
	MissingDependencyError,
	OperationError,
	ResolutionError,
	ResourceError,
	UnknownReferenceError,
} from "../kernel/errors";

describe("error taxonomy", () => {
	test("categories extend DataIntegrationError and carry names", () => {
		const errors = [
			new InitializationError("init"),
			new IngestionError("ingest"),
			new OperationError("op"),
			new ResolutionError("resolve"),
			new ResourceError("resource"),
		];
		for (const error of errors) {
			expect(error).toBeInstanceOf(DataIntegrationError);
			expect(error.name).not.toBe("DataIntegrationError");
			expect(error.name.length).toBeGreaterThan(0);
		}
	});

	test("resolution subtypes are distinguishable", () => {
		const unknown = new UnknownReferenceError("nope");
		const missing = new MissingDependencyError("base purged", "ref_deadbeef");
		expect(unknown).toBeInstanceOf(ResolutionError);
		expect(missing).toBeInstanceOf(ResolutionError);
		expect(missing.missingId).toBe("ref_deadbeef");
		expect(unknown).not.toBeInstanceOf(MissingDependencyError);
	});

	test("original cause is preserved", () => {
		const cause = new Error("root cause");
		const wrapped = new OperationError("failed", { cause });
		expect(wrapped.cause).toBe(cause);
	});
});
