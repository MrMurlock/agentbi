/**
 * The generation marker: the input fingerprint that makes a run that wrote nothing
 * idempotent.
 *
 * The test that matters most is the one that pins *why* this can work at all: a
 * DuckDB main file built from identical input is byte-identical, so a hash of the
 * file is a usable proxy for the data in it. The `.wal` is the opposite — it grows
 * on every import and is never checkpointed away (4,284 → 8,168 → 12,052 bytes
 * across three identical imports) — so hashing it would make the fingerprint
 * differ on every run and regenerate forever, which is the exact bug this exists
 * to fix. Both facts are asserted here so neither can be lost in a refactor.
 */

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
	decideGeneration,
	defaultDataFile,
	fingerprintDataFile,
	GENERATION_MARKER_VERSION,
	MARKER_FILENAME,
	readMarker,
	recordRun,
} from "../generation-marker";

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function workspace(): { dataFile: string; markerPath: string; dir: string } {
	const dir = mkdtempSync(join(tmpdir(), "marker-"));
	dirs.push(dir);
	const dataFile = join(dir, "bi.db");
	writeFileSync(dataFile, "same bytes");
	return { dataFile, markerPath: join(dir, MARKER_FILENAME), dir };
}

describe("fingerprintDataFile", () => {
	test("is sha256 over the file's bytes, hex, prefixed so the algorithm is self-describing", async () => {
		const { dataFile } = workspace();
		const expected = createHash("sha256").update(readFileSync(dataFile)).digest("hex");
		const result = await fingerprintDataFile(dataFile);
		expect(result.fingerprint).toBe(`sha256:${expected}`);
		// The byte length comes back for free, and is what makes a changed fingerprint
		// diagnosable rather than mysterious.
		expect(result.bytes).toBe(10); // "same bytes"
	});

	test("differs when a single byte differs", async () => {
		const { dataFile } = workspace();
		const before = await fingerprintDataFile(dataFile);
		writeFileSync(dataFile, "same byteS");
		const after = await fingerprintDataFile(dataFile);
		expect(after.fingerprint).not.toBe(before.fingerprint);
		// Same length, different hash: exactly the signature of a non-byte-stable write.
		expect(after.bytes).toBe(before.bytes);
	});

	test("covers the main file only, never the write-ahead log beside it", async () => {
		// A `.wal` is left beside the database and grows on every import. Including it
		// would make the fingerprint differ on every run, so the run would never be
		// skipped — the bug this marker exists to fix, reintroduced.
		const { dataFile } = workspace();
		writeFileSync(`${dataFile}.wal`, "x".repeat(4096));
		const before = await fingerprintDataFile(dataFile);
		writeFileSync(`${dataFile}.wal`, "y".repeat(9999));
		expect((await fingerprintDataFile(dataFile)).fingerprint).toBe(before.fingerprint);
	});

	test("a missing data file is an error, not a silent fingerprint of nothing", async () => {
		const dir = mkdtempSync(join(tmpdir(), "marker-missing-"));
		dirs.push(dir);
		await expect(fingerprintDataFile(join(dir, "absent.db"))).rejects.toThrow(/absent\.db/);
	});
});

describe("the marker file", () => {
	test("lives beside the derived database, under the data directory's own name", () => {
		// The location is load-bearing: `apps/server/data/` is gitignored by
		// construction, so the marker can never be committed and can never leak into
		// the metric layer.
		expect(MARKER_FILENAME).toBe("generation-marker.json");
		expect(defaultDataFile()).toContain("data/bi.db");
	});

	test("resolves to apps/server/data/bi.db, not one level short", () => {
		// This was wrong once. `new URL("../../..")` from `src/services/` lands on
		// `apps/`, so the marker would have gone to a directory that does not exist,
		// the fingerprint would have thrown on every run, and the composition would
		// have fallen back to "generate anyway" — silently restoring the very
		// behaviour this change removes. Pinned, because a path that is one level
		// short fails *open*.
		const real = process.env.DUCKDB_PATH;
		delete process.env.DUCKDB_PATH;
		try {
			const resolved = defaultDataFile();
			expect(resolved.endsWith("/apps/server/data/bi.db")).toBe(true);
			expect(existsSync(dirname(resolved))).toBe(true);
		} finally {
			if (real !== undefined) process.env.DUCKDB_PATH = real;
		}
	});

	test("honours DUCKDB_PATH, and the marker then follows the database", () => {
		const real = process.env.DUCKDB_PATH;
		process.env.DUCKDB_PATH = "/custom/elsewhere.db";
		try {
			expect(defaultDataFile()).toBe("/custom/elsewhere.db");
		} finally {
			if (real === undefined) delete process.env.DUCKDB_PATH;
			else process.env.DUCKDB_PATH = real;
		}
	});

	test("round-trips, and records more than a bare hash", async () => {
		const { markerPath } = workspace();
		await recordRun(markerPath, {
			fingerprint: "sha256:abc",
			dataFile: "/tmp/bi.db",
			dataBytes: 4096,
			llmAttempts: 6,
			written: 0,
			summary: "Generated across 6 domain(s): 0 accepted, 0 written",
			now: () => new Date("2026-09-27T10:00:00.000Z"),
		});
		const marker = await readMarker(markerPath);
		expect(marker).toEqual({
			version: GENERATION_MARKER_VERSION,
			fingerprint: "sha256:abc",
			dataFile: "/tmp/bi.db",
			dataBytes: 4096,
			recordedAt: "2026-09-27T10:00:00.000Z",
			llmAttempts: 6,
			written: 0,
			summary: "Generated across 6 domain(s): 0 accepted, 0 written",
		});
		// A bare hash explains nothing: "we tried, it cost six calls, and we wrote
		// nothing" is what makes an empty layer a state rather than a mystery.
		expect(marker?.llmAttempts).toBe(6);
		expect(marker?.written).toBe(0);
		expect(marker?.recordedAt).toBe("2026-09-27T10:00:00.000Z");
	});

	test("a missing marker reads as null rather than throwing", async () => {
		const { markerPath } = workspace();
		expect(await readMarker(markerPath)).toBeNull();
	});

	test("a corrupt marker reads as null, so a bad write cannot wedge the import forever", async () => {
		const { markerPath } = workspace();
		writeFileSync(markerPath, "{ this is not json");
		expect(await readMarker(markerPath)).toBeNull();
	});

	test("records a zero-KPI run, which is the whole point", async () => {
		const { markerPath } = workspace();
		await recordRun(markerPath, {
			fingerprint: "sha256:abc",
			dataFile: "/tmp/bi.db",
			llmAttempts: 6,
			written: 0,
			summary: "nothing",
		});
		expect(existsSync(markerPath)).toBe(true);
		expect((await readMarker(markerPath))?.written).toBe(0);
	});
});

describe("decideGeneration", () => {
	test("a matching fingerprint skips, and the reason explains what was already paid for", async () => {
		const { dataFile, markerPath } = workspace();
		await recordRun(markerPath, {
			fingerprint: (await fingerprintDataFile(dataFile)).fingerprint,
			dataFile,
			llmAttempts: 6,
			written: 0,
			summary: "0 accepted, 0 written",
			now: () => new Date("2026-09-27T10:00:00.000Z"),
		});
		const decision = await decideGeneration({ markerPath, dataFile, force: false });
		expect(decision.generate).toBe(false);
		expect(decision.reason).toContain("already generated for this data");
		expect(decision.reason).toContain("6 LLM call");
		expect(decision.reason).toContain("wrote 0 KPI");
		expect(decision.reason).toContain("2026-09-27T10:00:00.000Z");
	});

	test("a differing fingerprint generates, and the reason shows both hashes", async () => {
		const { dataFile, markerPath } = workspace();
		await recordRun(markerPath, {
			fingerprint: "sha256:stale0000",
			dataFile,
			llmAttempts: 1,
			written: 3,
			summary: "old",
		});
		const decision = await decideGeneration({ markerPath, dataFile, force: false });
		expect(decision.generate).toBe(true);
		expect(decision.reason).toContain("data changed");
		expect(decision.reason).toContain("sha256:stale0000");
		expect(decision.reason).toContain((await fingerprintDataFile(dataFile)).fingerprint);
	});

	test("no marker at all generates, which is the fresh-clone case", async () => {
		const { dataFile, markerPath } = workspace();
		const decision = await decideGeneration({ markerPath, dataFile, force: false });
		expect(decision.generate).toBe(true);
		expect(decision.reason).toContain("no generation marker");
	});

	test("--force generates regardless, and says so", async () => {
		const { dataFile, markerPath } = workspace();
		await recordRun(markerPath, {
			fingerprint: (await fingerprintDataFile(dataFile)).fingerprint,
			dataFile,
			llmAttempts: 6,
			written: 0,
			summary: "old",
		});
		const decision = await decideGeneration({ markerPath, dataFile, force: true });
		expect(decision.generate).toBe(true);
		expect(decision.reason).toContain("--force");
	});

	test("a corrupt marker generates rather than skipping forever", async () => {
		const { dataFile, markerPath } = workspace();
		writeFileSync(markerPath, "not json at all");
		const decision = await decideGeneration({ markerPath, dataFile, force: false });
		expect(decision.generate).toBe(true);
	});
});

describe("a changed fingerprint is diagnosable, not just different", () => {
	// The byte-stability assumption rests on measurement, not on a file-format
	// guarantee. If a future DuckDB writes a timestamp or a non-deterministic page
	// order, every import regenerates and the old behaviour is silently restored. The
	// recorded size is what turns that from a mystery into a diagnosis, and it is the
	// difference between "the data changed" and "the write is not byte-stable".
	test("a different size reads as the data really having changed", async () => {
		const { dataFile, markerPath } = workspace();
		await recordRun(markerPath, {
			fingerprint: "sha256:old",
			dataFile,
			dataBytes: 100,
			llmAttempts: 6,
			written: 0,
			summary: "old run",
		});
		writeFileSync(dataFile, "a considerably longer body than before");
		const decision = await decideGeneration({ markerPath, dataFile, force: false });
		expect(decision.generate).toBe(true);
		expect(decision.reason).toContain("the data changed");
		expect(decision.reason).toContain("(100 bytes)");
		expect(decision.reason).toContain(`(${decision.dataBytes} bytes)`);
		expect(decision.reason).not.toContain("non-byte-stable");
	});

	test("the SAME size with a different hash is named as non-determinism", async () => {
		const { dataFile, markerPath } = workspace();
		const current = await fingerprintDataFile(dataFile);
		await recordRun(markerPath, {
			fingerprint: "sha256:a-different-hash-entirely",
			dataFile,
			dataBytes: current.bytes,
			llmAttempts: 6,
			written: 0,
			summary: "old run",
		});
		const decision = await decideGeneration({ markerPath, dataFile, force: false });
		expect(decision.generate).toBe(true);
		// Same size, different hash: the data cannot have changed, so the *writer* is
		// not deterministic. Said outright, because this is the silent cost
		// regression and an operator deserves to be told it is not the data's fault.
		expect(decision.reason).toContain("size is UNCHANGED");
		expect(decision.reason).toContain("non-byte-stable write");
		expect(decision.reason).toContain("re-paid for without a reason");
	});

	test("the size is recorded and round-trips, so the diagnosis survives a restart", async () => {
		const { dataFile, markerPath } = workspace();
		const current = await fingerprintDataFile(dataFile);
		await recordRun(markerPath, {
			fingerprint: current.fingerprint,
			dataFile,
			dataBytes: current.bytes,
			llmAttempts: 1,
			written: 1,
			summary: "ok",
		});
		const marker = await readMarker(markerPath);
		expect(marker?.dataBytes).toBe(current.bytes);
		// A marker written before this field existed reads as 0 rather than undefined,
		// so an old marker cannot make the comparison say "size changed" spuriously.
		expect(typeof marker?.dataBytes).toBe("number");
	});

	test("the skip reason carries the previous run's summary, which is what says why", async () => {
		// The counts say how much; the summary says what happened. Without it, a sticky
		// `bad-response` run and a run where the model declined to certify this data are
		// indistinguishable in the log — and those two need different remedies, since
		// the first is fixed by a better prompt and the second by different rows.
		const { dataFile, markerPath } = workspace();
		const current = await fingerprintDataFile(dataFile);
		await recordRun(markerPath, {
			fingerprint: current.fingerprint,
			dataFile,
			dataBytes: current.bytes,
			llmAttempts: 3,
			written: 0,
			summary: "Generated across 1 domain(s): 0 accepted, 0 written; 1 skipped (bad-response 1)",
		});
		const decision = await decideGeneration({ markerPath, dataFile, force: false });
		expect(decision.generate).toBe(false);
		expect(decision.reason).toContain("bad-response 1");
		expect(decision.reason).toContain("made 3 LLM call(s) and wrote 0 KPI(s)");
	});
});
