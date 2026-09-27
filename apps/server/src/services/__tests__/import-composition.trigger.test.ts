/**
 * The generation trigger, owned by the composition.
 *
 * The generator no longer skips on its own — it is a worker that runs when asked
 * and pays for every call it makes. Idempotence therefore lives here, keyed on a
 * fingerprint of the derived database, and these tests hold six properties of that
 * decision. The one that matters most is the last: a layer that already holds KPIs
 * must **not** be a reason to skip, because that was the old guard and keeping it
 * would block regeneration when new data arrives.
 */

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ConfigLoader } from "config";
import type { DataIntegration, DataReference } from "data-integration";
import type { GenerateKPIsResult, LLMClient } from "kpi-generator";
import { importOperationalDataWithGeneration } from "../import-composition";
import { MARKER_FILENAME, readMarker } from "../generation-marker";

const dirs: string[] = [];
let logs: string[] = [];
let warn: string[] = [];
const realLog = console.log;
const realWarn = console.warn;

beforeEach(() => {
	logs = [];
	warn = [];
	console.log = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
	console.warn = (...args: unknown[]) => { warn.push(args.map(String).join(" ")); };
});
afterEach(() => {
	console.log = realLog;
	console.warn = realWarn;
	while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});

function fakeReference(id: string): DataReference {
	return { id, kind: "base", schema: [], rowCount: 0, createdAt: "2026-01-01T00:00:00.000Z" };
}

const data = {} as unknown as DataIntegration;
const configLoader = {} as unknown as ConfigLoader;
const llm = {} as unknown as LLMClient;

/** A temp data file standing in for the derived database, plus its marker path. */
function workspace(bytes = "same bytes"): { dataFile: string; markerPath: string } {
	const dir = mkdtempSync(join(tmpdir(), "trigger-"));
	dirs.push(dir);
	const dataFile = join(dir, "bi.db");
	writeFileSync(dataFile, bytes);
	return { dataFile, markerPath: join(dir, MARKER_FILENAME) };
}

const imported = async () => ({ orders: fakeReference("orders") });

/** One import with the marker path already made unwritable by the caller. */
async function importOperationalDataWithComposition(
	dataFile: string,
	generate?: () => Promise<GenerateKPIsResult>,
): Promise<void> {
	await importOperationalDataWithGeneration({
		configLoader, llm, data, dataFile,
		importData: imported,
		generate: (async () => (generate ? generate() : result({ written: ["survivor"] }))) as never,
	});
}

function result(over: Partial<GenerateKPIsResult> = {}): GenerateKPIsResult {
	return { ran: true, written: [], skipped: [], llmCalls: 1, llmAttempts: 6, summary: "0 accepted, 0 written", ...over };
}

/** Runs the composition and counts how many times generation was actually asked for. */
async function trigger(opts: {
	dataFile: string;
	force?: boolean;
	generate?: () => Promise<GenerateKPIsResult>;
}): Promise<{ generation: GenerateKPIsResult | null; calls: number }> {
	let calls = 0;
	const inner = opts.generate ?? (async () => result());
	const out = await importOperationalDataWithGeneration({
		configLoader,
		llm,
		data,
		importData: imported,
		generate: (async () => { calls += 1; return inner(); }) as never,
		dataFile: opts.dataFile,
		...(opts.force === undefined ? {} : { force: opts.force }),
	});
	return { generation: out.generation, calls };
}

describe("the fingerprint trigger", () => {
	test("no marker at all (fresh clone): generates", async () => {
		const { dataFile, markerPath } = workspace();
		const { calls } = await trigger({ dataFile });
		expect(calls).toBe(1);
		expect(logs.join("\n")).toContain("no generation marker");
		// A fresh clone must not be blocked by the absence of operational state.
		expect(await readMarker(markerPath)).not.toBeNull();
	});

	test("a deleted marker is distinguished from never having generated", async () => {
		// The adjacent case to `rm -rf data/`: the database survives and only the
		// marker is gone. From the data directory alone that is indistinguishable from
		// a fresh clone, so the log consults the layer — KPIs present with no marker is
		// the signature of a removed marker, and it is worth saying so, because one of
		// the two costs a paid run by accident and the other by design.
		const { dataFile, markerPath } = workspace();
		await trigger({ dataFile, generate: async () => result({ written: ["revenue_by_channel"] }) });
		rmSync(markerPath, { force: true });
		expect(await readMarker(markerPath)).toBeNull();
		logs = [];

		let asked = 0;
		await importOperationalDataWithGeneration({
			// The layer still holds a KPI, which is the only thing that tells the two
			// cases apart.
			configLoader: { get: async () => ({ domains: [{ id: "comercial" }], kpis: [{ id: "revenue_by_channel" }] }) } as never,
			llm,
			data,
			dataFile,
			importData: imported,
			generate: (async () => { asked += 1; return result(); }) as never,
		});
		expect(asked).toBe(1);
		expect(logs.join("\n")).toContain("the marker was removed rather than never written");
	});

	test("the skip path does not read the layer: the hint is lazy", async () => {
		// The layer size exists only to disambiguate a *missing* marker. Reading it
		// eagerly would put a config scan on the path that skips generation — the one
		// path where nothing else is going to read the layer, because the generator is
		// not called. The hint is a function for exactly this reason, and this pins it.
		const { dataFile, markerPath } = workspace();
		await trigger({ dataFile });
		let reads = 0;
		await importOperationalDataWithGeneration({
			configLoader: { get: async () => { reads += 1; return { domains: [], kpis: [] }; } } as never,
			llm,
			data,
			dataFile,
			importData: imported,
			generate: (async () => { throw new Error("must not generate on a matching fingerprint"); }) as never,
		});
		expect(reads).toBe(0);
		expect(await readMarker(markerPath)).not.toBeNull();
	});

	test("an empty layer with no marker reads as never generated", async () => {
		// The other half of the distinction, so the wording is not just an alarming
		// message attached to every fresh clone.
		const { dataFile } = workspace();
		const { calls } = await trigger({ dataFile });
		expect(calls).toBe(1);
		expect(logs.join("\n")).toContain("has not been generated against yet");
		expect(logs.join("\n")).not.toContain("was removed");
	});

	test("a missing marker is not a hard error when the layer cannot be read", async () => {
		const { dataFile } = workspace();
		let asked = 0;
		await importOperationalDataWithGeneration({
			configLoader: { get: async () => { throw new Error("layer unreadable"); } } as never,
			llm,
			data,
			dataFile,
			importData: imported,
			generate: (async () => { asked += 1; return result(); }) as never,
		});
		// A decision is still reached, and generation still happens.
		expect(asked).toBe(1);
		expect(logs.join("\n")).toContain("no generation marker");
	});

	test("matching fingerprint: 0 LLM calls, and the log says why it skipped", async () => {
		const { dataFile, markerPath } = workspace();
		await trigger({ dataFile });
		const before = (await readMarker(markerPath))?.recordedAt;

		const { calls, generation } = await trigger({ dataFile });
		expect(calls).toBe(0);
		expect(generation?.ran).toBe(false);
		expect(generation?.llmAttempts).toBe(0);
		expect(logs.join("\n")).toContain("already generated for this data");
		// The reason is not a bare "skipped": it carries what the previous run cost,
		// so an empty layer is an explainable state rather than a mystery.
		expect(logs.join("\n")).toContain("6 LLM call");
		expect(logs.join("\n")).toContain("wrote 0 KPI");
		// A skip must not rewrite the marker: nothing happened, so nothing is recorded.
		expect((await readMarker(markerPath))?.recordedAt).toBe(before);
	});

	test("differing fingerprint: generates, and the log says why", async () => {
		const { dataFile } = workspace("first bytes");
		await trigger({ dataFile });
		logs = [];
		// Same path, new bytes — what a real re-import writes.
		writeFileSync(dataFile, "second bytes");
		const { calls } = await trigger({ dataFile });

		expect(calls).toBe(1);
		expect(logs.join("\n")).toContain("the data changed");
	});

	test("--force generates regardless, and rewrites the marker", async () => {
		const { dataFile, markerPath } = workspace();
		await trigger({ dataFile, generate: async () => result({ written: [], llmAttempts: 6, summary: "first run" }) });
		logs = [];

		const { calls } = await trigger({
			dataFile,
			force: true,
			// A distinctive outcome, so "was the marker rewritten?" is answered by its
			// contents rather than by a timestamp that may not tick between two runs
			// in the same millisecond.
			generate: async () => result({ written: ["forced_one"], llmAttempts: 2, summary: "forced run" }),
		});
		expect(calls).toBe(1);
		expect(logs.join("\n")).toContain("--force");

		const marker = await readMarker(markerPath);
		expect(marker?.summary).toBe("forced run");
		expect(marker?.written).toBe(1);
		expect(marker?.llmAttempts).toBe(2);
	});

	test("a run that wrote 0 KPIs still writes the marker, so the next import skips", async () => {
		const { dataFile, markerPath } = workspace();
		const { calls } = await trigger({ dataFile, generate: async () => result({ written: [] }) });
		expect(calls).toBe(1);
		expect((await readMarker(markerPath))?.written).toBe(0);

		// The behaviour change, stated as a test: this no longer retries on its own.
		let asked = 0;
		await trigger({ dataFile, generate: async () => { asked += 1; return result(); } });
		expect(asked).toBe(0);
	});

	test("kpis.length > 0 no longer short-circuits: generation is asked regardless", async () => {
		// The guard being removed. The composition no longer consults the layer's KPI
		// count at all, so a run that left KPIs behind cannot block a later one.
		const { dataFile } = workspace("first bytes");
		await trigger({ dataFile, generate: async () => result({ written: ["revenue_by_channel"] }) });
		let asked = 0;
		// Same bytes, --force: this is the shape of "the layer holds KPIs and we
		// generate anyway", which the old guard would have refused.
		await trigger({ dataFile, force: true, generate: async () => { asked += 1; return result(); } });
		expect(asked).toBe(1);
	});

	test("a thrown generation does NOT write a marker, so a crash is not sticky", async () => {
		const { dataFile, markerPath } = workspace();
		await trigger({ dataFile, generate: async () => { throw new Error("llm exploded"); } });
		// A crash is not an outcome. Sticking it would turn one transient failure into
		// a permanently empty layer that only --force can clear.
		expect(await readMarker(markerPath)).toBeNull();
	});

	test("no LLM call completed: NO marker, so a wrong key is not permanent", async () => {
		// The distinction the stickiness rule turns on: an empty result is a result, and
		// no result at all is not. Every call failed in transport, so nothing was
		// generated, nothing was decided, and the next import must be free to try again.
		const { dataFile, markerPath } = workspace();
		const { calls } = await trigger({
			dataFile,
			generate: async () => result({ written: [], llmCalls: 0, llmAttempts: 6 }),
		});
		expect(calls).toBe(1);
		expect(await readMarker(markerPath)).toBeNull();
		// And it says so, rather than failing silently.
		expect(warn.join("\n")).toContain("no marker recorded");
		expect(warn.join("\n")).toContain("6 attempt(s)");

		// The next import is free to try again — no --force needed.
		let asked = 0;
		await trigger({ dataFile, generate: async () => { asked += 1; return result(); } });
		expect(asked).toBe(1);
	});

	test("no call attempted at all: also no marker, by the same condition", async () => {
		// `llmAttempts === 0` reaches this path — a budget of 0 would do it — and is
		// excluded by the same `llmCalls > 0` test, since attempts >= calls always.
		// Nothing was attempted, so there is nothing to be sticky about.
		const { dataFile, markerPath } = workspace();
		const { calls } = await trigger({
			dataFile,
			generate: async () => result({ written: [], llmCalls: 0, llmAttempts: 0 }),
		});
		expect(calls).toBe(1);
		expect(await readMarker(markerPath)).toBeNull();
	});

	test("a PARTIAL result is sticky: some calls failed, some completed", async () => {
		// Deliberate, and the kind of decision a reader would otherwise assume was an
		// oversight. A partial result *is* a result: the loop finished and decided
		// every candidate it reached. The alternative reopens the loop this marker
		// exists to close — one chronically-429ing domain would stop any run from ever
		// being recorded, and every import would pay again.
		const { dataFile, markerPath } = workspace();
		const { calls } = await trigger({
			dataFile,
			generate: async () =>
				result({ written: ["revenue_by_channel"], llmCalls: 3, llmAttempts: 6, summary: "1 accepted, 3 transport failures" }),
		});
		expect(calls).toBe(1);
		const marker = await readMarker(markerPath);
		expect(marker).not.toBeNull();
		expect(marker?.llmAttempts).toBe(6);
		expect(marker?.written).toBe(1);
		// The shortfall is not hidden: the marker carries the attempt count and summary.
		expect(marker?.summary).toContain("3 transport failures");

		// And the next import skips, citing that cost.
		logs = [];
		let asked = 0;
		await trigger({ dataFile, generate: async () => { asked += 1; return result(); } });
		expect(asked).toBe(0);
		expect(logs.join("\n")).toContain("already generated for this data");
	});

	test("the condition is the field, not a re-derivation from skipped", async () => {
		// A `skipped` array full of transport entries but `llmCalls > 0` must still be
		// sticky: re-deriving the rule from the skip list would drift from the number
		// the marker reports, which is the whole point of using the field.
		const { dataFile, markerPath } = workspace();
		await trigger({
			dataFile,
			generate: async () => ({
				...result({ written: [], llmCalls: 2, llmAttempts: 6 }),
				skipped: [
					{ kind: "transport", id: null, reason: "LLM call failed: 429" },
					{ kind: "transport", id: null, reason: "LLM call failed: 429" },
				],
			}),
		});
		expect(await readMarker(markerPath)).not.toBeNull();
	});

	test("a marker that cannot be written does NOT fail the import", async () => {
		// The marker is a cache. A cache write that fails must not fail the write that
		// succeeded: the KPIs are already on disk, and this module's contract is that
		// generation is strictly additive. Made unwritable by putting a directory where
		// the marker file goes, which is what a read-only mount or a botched cleanup
		// looks like from here.
		const { dataFile } = workspace();
		// A directory where the marker file belongs: what a read-only mount or a
		// botched cleanup looks like from the writer's side.
		mkdirSync(dirname(dataFile) + `/${MARKER_FILENAME}`);
		let generated = 0;
		const out = await importOperationalDataWithGeneration({
			configLoader, llm, data, dataFile,
			importData: imported,
			generate: (async () => { generated += 1; return result({ written: ["survivor"] }); }) as never,
		});
		// A result, not a throw.
		expect(out.generation?.written).toEqual(["survivor"]);
		expect(generated).toBe(1);
	});

	test("a marker that cannot be written says the LOOP is back, not merely that it failed", async () => {
		// The consequence that must not be left implicit: nothing was recorded, so the
		// next import over this same data pays for a full run again — and every one of
		// those runs ends here too. A warning reading "could not write the marker"
		// invites the reader to treat it as a nuisance; it is the condition this whole
		// feature exists to avoid.
		const { dataFile } = workspace();
		// A directory where the marker file belongs: what a read-only mount or a
		// botched cleanup looks like from the writer's side.
		mkdirSync(dirname(dataFile) + `/${MARKER_FILENAME}`);
		await importOperationalDataWithComposition(dataFile);
		const said = warn.join("\n");
		expect(said).toContain("the loop this change exists to close is back");
		expect(said).toContain("will pay for a full generation run again");
		// And it must not read as a mere nuisance.
		expect(said).not.toMatch(/could not write the marker\.?$/);
	});

	test("a marker that cannot be written costs a repeated run, and that is what the warning claims", async () => {
		// The loop, demonstrated rather than asserted. Two imports with an unwritable
		// marker: both generate, and both pay.
		const { dataFile } = workspace();
		// A directory where the marker file belongs: what a read-only mount or a
		// botched cleanup looks like from the writer's side.
		mkdirSync(dirname(dataFile) + `/${MARKER_FILENAME}`);
		let paid = 0;
		for (let attempt = 0; attempt < 2; attempt += 1) {
			await importOperationalDataWithComposition(dataFile, async () => { paid += 1; return result(); });
		}
		// The honest characterisation: the loop IS back. The fix's value is that the
		// warning says so, and that the import still succeeds.
		expect(paid).toBe(2);
		expect(await readMarker(join(dirname(dataFile), MARKER_FILENAME))).toBeNull();
	});

	test("a failed marker write does not also claim the next import will skip", async () => {
		// The module must not contradict itself. When the write failed the marker is
		// absent, so the next import pays again — it does not skip. Emitting both
		// warnings would tell the operator the cost has stopped when it has not, and
		// that is the more dangerous of the two mistakes.
		const { dataFile } = workspace();
		mkdirSync(dirname(dataFile) + `/${MARKER_FILENAME}`);
		await importOperationalDataWithComposition(dataFile, async () => result({ written: [] }));
		const said = warn.join("\n");
		expect(said).toContain("the loop this change exists to close is back");
		expect(said).not.toContain("the next import over this same data will skip");
		expect(said).not.toContain("Pass --force to try again");
	});

	test("a successful marker write over an empty result DOES claim the next import will skip", async () => {
		// The complement, so the gate above is pinned as a consequence of the record
		// landing rather than of the wording being deleted.
		const { dataFile } = workspace();
		await importOperationalDataWithComposition(dataFile, async () => result({ written: [] }));
		const said = warn.join("\n");
		expect(said).toContain("recorded, so the next import over this same data will skip");
		expect(said).not.toContain("the loop this change exists to close is back");
	});

	test("the import throwing: no fingerprint, no marker, no generation, and it propagates", async () => {
		// The one failure mode that legitimately fails the import, and the only one of
		// the four that was untested. The import is the primary operation; generation is
		// strictly additive to it and must not soften it.
		const { dataFile, markerPath } = workspace();
		let generated = 0;
		let threw: Error | null = null;
		try {
			await importOperationalDataWithGeneration({
				configLoader, llm, data, dataFile,
				importData: async () => { throw new Error("workbook unreadable"); },
				generate: (async () => { generated += 1; return result(); }) as never,
			});
		} catch (error) {
			threw = error as Error;
		}
		expect(threw?.message).toContain("workbook unreadable");
		// Nothing downstream happened at all.
		expect(generated).toBe(0);
		expect(await readMarker(markerPath)).toBeNull();
		expect(logs.join("\n")).not.toContain("Generation trigger");
	});

	test("the fingerprint is taken AFTER the import, not before", async () => {
		// The import *writes* the database. Fingerprinting first would hash the
		// pre-import file, compare it with a marker recorded from a post-import one,
		// and regenerate on every run — the exact loop this change closes. Proven here
		// by having the import write the file: the recorded fingerprint must be of the
		// bytes the import produced.
		const { dataFile, markerPath } = workspace("pre-import bytes");
		await importOperationalDataWithGeneration({
			configLoader,
			llm,
			data,
			dataFile,
			importData: async () => {
				writeFileSync(dataFile, "post-import bytes");
				return { orders: fakeReference("orders") };
			},
			generate: (async () => result()) as never,
		});
		const marker = await readMarker(markerPath);
		const expected = createHash("sha256").update("post-import bytes").digest("hex");
		expect(marker?.fingerprint).toBe(`sha256:${expected}`);
	});

	test("skipGeneration still bypasses the whole hook, marker included", async () => {
		const { dataFile, markerPath } = workspace();
		let asked = 0;
		const out = await importOperationalDataWithGeneration({
			configLoader,
			llm,
			data,
			skipGeneration: true,
			importData: imported,
			dataFile,
			generate: (async () => { asked += 1; return result(); }) as never,
		});
		expect(out.generation).toBeNull();
		expect(asked).toBe(0);
		expect(await readMarker(markerPath)).toBeNull();
	});
});
