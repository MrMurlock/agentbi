/**
 * The generation marker: what makes a run that wrote nothing idempotent.
 *
 * ## Why this exists
 *
 * The old trigger was `config.kpis.length > 0 && force !== true`, so nothing recorded
 * that a generation run had *happened*. A dataset the model cannot certify therefore
 * left the layer empty, and the next `db:ops:import` paid for the whole run again:
 * **6 LLM calls, ≈70k prompt tokens, ≈10 minutes, per import, indefinitely** — and
 * "never tried" was indistinguishable from "tried forty times".
 *
 * ## Why the decision lives here and not in `packages/kpi-generator`
 *
 * This is application policy and it needs the application's filesystem: the marker
 * lives in `apps/server/data/`, and the generator is not allowed to learn an
 * application path. That is not only taste — it is already enforced. The generator's
 * own `surface.test.ts` asserts that production modules import nothing outside
 * `config`, `data-integration` and `@langchain/openai`, so a `node:fs`/`node:crypto`
 * import to hash a file would fail a test the package already has. The seam was
 * decided by the dependency boundary, not chosen.
 *
 * ## The fingerprint is a file hash, and that is a real limitation
 *
 * A hash of the *file* is not a hash of the *data*: re-exporting the same rows from
 * the workbook produces different bytes and regenerates. The mitigation is that the
 * decision is returned with a **reason**, and the caller logs it, so a surprising
 * regeneration is visible rather than mysterious. Making the hash content-aware would
 * mean reading every table, which is a different and much more expensive decision.
 *
 * ## Why the file hash is usable at all
 *
 * Measured, on this DuckDB build: a main database file written from identical input
 * is **byte-identical** across repeated writes into the same path (three consecutive
 * imports produced the same sha256), so the hash is a stable proxy for the data. The
 * `.wal` beside it is the opposite — it is left behind and **grows on every import**
 * (4,284 → 8,168 → 12,052 bytes across three identical imports) and is never
 * checkpointed away. Hashing it would make the fingerprint differ on every run, so
 * `fingerprintDataFile` deliberately reads the **main file only**.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The marker's filename, inside the data directory beside the derived database. */
export const MARKER_FILENAME = "generation-marker.json";

/**
 * Bumped if the shape ever changes incompatibly. A marker of a different version is
 * treated as absent, so a version bump regenerates once rather than misreading an
 * older file.
 */
export const GENERATION_MARKER_VERSION = 1;

/** What one completed generation run left behind, and what it cost. */
export interface GenerationMarker {
	version: number;
	/** `sha256:<hex>` of the DuckDB **main** file, never the `.wal`. */
	fingerprint: string;
	/**
	 * The same file's size in bytes, recorded so a *changed* fingerprint can be read
	 * rather than guessed at: same size with a different hash is self-evidently a
	 * non-deterministic write, and a different size is the data really changing.
	 *
	 * This is the defence for the byte-stability assumption below, which rests on
	 * measurement rather than on a file-format guarantee.
	 */
	dataBytes: number;
	/** Which file was hashed, so the log can name it. */
	dataFile: string;
	recordedAt: string;
	/** Provider calls *attempted*, which is the number to multiply by a cost. */
	llmAttempts: number;
	/** KPIs committed. `0` is the case this whole module exists for. */
	written: number;
	/** The run's own one-line summary, kept verbatim so it stays diagnosable. */
	summary: string;
}

export interface GenerationDecision {
	/** Whether the caller should call the generator at all. */
	generate: boolean;
	/** A complete sentence for the log. Every branch has one; none is silent. */
	reason: string;
	/** The fingerprint of the data as it is now, whether or not a marker existed. */
	fingerprint: string;
	/** The fingerprint's byte length; 0 when the data was not read (forced). */
	dataBytes: number;
	/** The marker that was found, or null. A caller rewriting it needs no re-read. */
	previous: GenerationMarker | null;
}

/**
 * The app's own statement of where its derived database lives.
 *
 * `DUCKDB_PATH` is `data-integration`'s variable and its default is the relative
 * `./data/bi.db`, which resolves against cwd — and `db:ops:import` runs from
 * `apps/server`. This default is therefore the same string by a different route, and
 * **the two must be changed together**: if `data-integration`'s schema default moves,
 * this moves with it or the fingerprint is taken of a file nobody wrote.
 */
export function defaultDataFile(): string {
	const configured = process.env.DUCKDB_PATH;
	if (configured !== undefined && configured.trim() !== "") {
		return configured;
	}
	// Two levels up from `src/services/` is the app root — `apps/server` — not
	// `apps/`. Resolved from this module's own URL so it is the same directory
	// whatever the cwd is, which is the same discipline `config-path.ts` uses.
	const appRoot = fileURLToPath(new URL("../..", import.meta.url));
	return join(appRoot, "data", "bi.db");
}

/**
 * `sha256:<hex>` and the byte length of the main file. The `.wal` is never read.
 *
 * The length is returned alongside the digest because it is free here — the bytes
 * are already in memory — and it is what turns a suspected non-deterministic write
 * from a mystery into a diagnosis. See `GenerationMarker.dataBytes`.
 */
export async function fingerprintDataFile(path: string): Promise<{ fingerprint: string; bytes: number }> {
	let raw: Buffer;
	try {
		raw = readFileSync(path);
	} catch (error) {
		// Surfaced rather than defaulted: a missing database is the caller's problem to
		// report, and a fingerprint of nothing would be a stable nothing — a skip
		// forever, generated by a file that was never there.
		throw new Error(`Cannot fingerprint the operational database at '${path}': ${error instanceof Error ? error.message : String(error)}`);
	}
	return { fingerprint: `sha256:${createHash("sha256").update(raw).digest("hex")}`, bytes: raw.byteLength };
}

/** The marker, or null if it is absent, unreadable, or of a version we do not speak. */
export async function readMarker(path: string): Promise<GenerationMarker | null> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, "utf-8"));
	} catch {
		// A corrupt marker is treated as no marker. The alternative — refusing to
		// import — would let one bad write wedge the pipeline permanently, which is a
		// far worse failure than one extra paid run.
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const candidate = parsed as Partial<GenerationMarker>;
	if (candidate.version !== GENERATION_MARKER_VERSION || typeof candidate.fingerprint !== "string") {
		return null;
	}
	return {
		version: candidate.version,
		fingerprint: candidate.fingerprint,
		dataFile: typeof candidate.dataFile === "string" ? candidate.dataFile : "",
		dataBytes: typeof candidate.dataBytes === "number" ? candidate.dataBytes : 0,
		recordedAt: typeof candidate.recordedAt === "string" ? candidate.recordedAt : "",
		llmAttempts: typeof candidate.llmAttempts === "number" ? candidate.llmAttempts : 0,
		written: typeof candidate.written === "number" ? candidate.written : 0,
		summary: typeof candidate.summary === "string" ? candidate.summary : "",
	};
}

export interface RunRecord {
	fingerprint: string;
	dataFile: string;
	/** The fingerprint's byte length; see `GenerationMarker.dataBytes`. */
	dataBytes?: number;
	llmAttempts: number;
	written: number;
	summary: string;
	now?: () => Date;
}

/** Write the marker for a completed run. The directory is created if absent. */
export async function writeMarker(path: string, marker: GenerationMarker): Promise<void> {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(marker, null, 2)}\n`, "utf-8");
}

/** Record a run that finished, whatever it produced. */
export async function recordRun(path: string, run: RunRecord): Promise<GenerationMarker> {
	const marker: GenerationMarker = {
		version: GENERATION_MARKER_VERSION,
		fingerprint: run.fingerprint,
		dataFile: run.dataFile,
		dataBytes: run.dataBytes ?? 0,
		recordedAt: (run.now?.() ?? new Date()).toISOString(),
		llmAttempts: run.llmAttempts,
		written: run.written,
		summary: run.summary,
	};
	await writeMarker(path, marker);
	return marker;
}

export interface DecideOptions {
	markerPath: string;
	dataFile: string;
	force?: boolean;
	/**
	 * How many KPIs the metric layer currently holds, asked for **lazily** and only
	 * when there is no marker.
	 *
	 * A missing marker is ambiguous on its own: a fresh clone and a deleted
	 * `generation-marker.json` look identical from the data directory. The layer
	 * breaks the tie — KPIs present with no marker means the marker was removed (or
	 * predates this mechanism), which is a different situation from never having run
	 * and worth saying plainly, because one of them costs a paid run by accident and
	 * the other by design. It is a function so the skip path never pays for the read,
	 * and `ConfigLoader.get()` memoizes, so when generation does follow it is free.
	 */
	layerKpiCount?: () => Promise<number>;
}

/**
 * Should the caller generate? And why — in a sentence fit to log.
 *
 * The order is deliberate: `--force` is checked before the fingerprint is taken, so
 * forcing never fails merely because the database is missing, and never pays for a
 * hash it will not use.
 */
export async function decideGeneration(options: DecideOptions): Promise<GenerationDecision> {
	if (options.force === true) {
		return {
			generate: true,
			reason: "--force was passed: regenerating regardless of the recorded marker",
			fingerprint: "",
			dataBytes: 0,
			previous: null,
		};
	}
	const current = await fingerprintDataFile(options.dataFile);
	const fingerprint = current.fingerprint;
	const previous = await readMarker(options.markerPath);
	if (previous === null) {
		// Asked for only here, and guarded: a caller that cannot report its layer size
		// must still get a decision rather than an error.
		let held = 0;
		let known = false;
		try {
			held = (await options.layerKpiCount?.()) ?? 0;
			known = options.layerKpiCount !== undefined;
		} catch {
			known = false;
		}
		const reason =
			known && held > 0
				? `no generation marker at ${options.markerPath}, but the layer already holds ${held} KPI(s): ` +
					"the marker was removed rather than never written, so this run is being paid for again"
				: `no generation marker at ${options.markerPath}: this data has not been generated against yet`;
		return { generate: true, reason, fingerprint, dataBytes: current.bytes, previous: null };
	}
	if (previous.fingerprint === fingerprint) {
		return {
			generate: false,
			reason:
				`already generated for this data (${fingerprint}): the previous run at ${previous.recordedAt} ` +
				`made ${previous.llmAttempts} LLM call(s) and wrote ${previous.written} KPI(s) — ` +
				`${previous.summary || "(no summary recorded)"}. ` +
				`Re-importing unchanged data would pay for the same run again; pass --force to repeat it`,
			fingerprint,
			dataBytes: current.bytes,
			previous,
		};
	}
	// The size is what makes this readable. A different hash with the *same* size is a
	// write that is not byte-stable, which would mean every import regenerates — the old
	// behaviour, restored, and a silent cost regression. A different size is the data
	// really having changed. The distinction costs nothing and turns one into a
	// diagnosis.
	const sameSize = previous.dataBytes === current.bytes;
	return {
		generate: true,
		reason:
			`the data changed: the marker records ${previous.fingerprint} (${previous.dataBytes} bytes) and the ` +
			`database is now ${fingerprint} (${current.bytes} bytes), previous run at ${previous.recordedAt} ` +
			`wrote ${previous.written} KPI(s)` +
			(sameSize
				? ". The size is UNCHANGED, so this is a non-byte-stable write rather than a change in the data — " +
					"if it repeats on every import, generation is being re-paid for without a reason"
				: ""),
		fingerprint,
		dataBytes: current.bytes,
		previous,
	};
}
