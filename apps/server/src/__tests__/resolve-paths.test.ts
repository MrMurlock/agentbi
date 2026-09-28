/**
 * Where things live, and where they are not.
 *
 * The resolver is the app's one statement of four locations, so its cases are
 * about **locations**: the documented defaults, which variable overrides which
 * answer, and — the half that is easy to get wrong and expensive to discover
 * late — the answers that are deliberately *absent*. `schema` and `excel` are
 * `undefined` when unset, and that absence is a decision rather than a gap: the
 * import inputs have no default in app code, because the directory they would
 * name is untracked, and the literal that used to name it resolved against the
 * wrong base and so pointed at a file that was never there.
 *
 * A resolver case is worth writing only where a later change could plausibly
 * break the contract, so the last two cases are about the seams rather than the
 * values: the `base` and `env` defaults, and the fact that resolving touches no
 * filesystem. That last one is what keeps "create the root" the boot path's job
 * instead of leaking in here, where a test could not see it happen.
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "bun:test";
import { resolvePaths } from "../resolve-paths";

/** Any base that is not the real one: the assertions are about the shape, not the machine. */
const BASE = join(tmpdir(), "agentbi-base");

describe("resolvePaths", () => {
	test("defaults to config/kpis and data/bi.db under the base", () => {
		expect(resolvePaths({}, BASE)).toEqual({
			root: join(BASE, "config", "kpis"),
			dataFile: join(BASE, "data", "bi.db"),
			schema: undefined,
			excel: undefined,
		});
	});

	test("the two defaults are the ones the app has always used", () => {
		// Named separately from the shape above because these two strings are the
		// contract with the operator: `apps/server/config/kpis` is the layer root
		// `ConfigLoader` is given, and `apps/server/data/bi.db` is the file
		// `generation-marker.test.ts` asserts the marker sits beside.
		const { root, dataFile } = resolvePaths({}, BASE);
		expect(root.endsWith("/config/kpis")).toBe(true);
		expect(dataFile.endsWith("/data/bi.db")).toBe(true);
	});

	test("the import inputs have no app-code default: unset reads as undefined", () => {
		// The assertion that would have caught the four deleted literals. A default
		// restored here would resolve against whatever base the process happened to
		// have, which is how `./data_example/schema.sql` came to name a file under
		// `apps/server/` that does not exist.
		const { schema, excel } = resolvePaths({}, BASE);
		expect(schema).toBeUndefined();
		expect(excel).toBeUndefined();
	});

	test("CONFIG_ROOT and DUCKDB_PATH each win, and independently", () => {
		// Independence is the point: setting one must not move the other, or a
		// caller who configures only the layer root would silently relocate the
		// database too.
		const onlyRoot = resolvePaths({ CONFIG_ROOT: "/mnt/layer" }, BASE);
		expect(onlyRoot.root).toBe("/mnt/layer");
		expect(onlyRoot.dataFile).toBe(join(BASE, "data", "bi.db"));

		const onlyData = resolvePaths({ DUCKDB_PATH: "/mnt/bi.db" }, BASE);
		expect(onlyData.root).toBe(join(BASE, "config", "kpis"));
		expect(onlyData.dataFile).toBe("/mnt/bi.db");
	});

	test("the import inputs are read verbatim when they are set", () => {
		const paths = resolvePaths(
			{
				OPS_SCHEMA_PATH: "/srv/ops/schema.sql",
				OPS_EXCEL_PATH: "/srv/ops/export.xlsx",
			},
			BASE,
		);
		expect(paths.schema).toBe("/srv/ops/schema.sql");
		expect(paths.excel).toBe("/srv/ops/export.xlsx");
	});

	test("a blank value reads as unset, for all four", () => {
		// `apps/server/.example_env` ships `KEY=""`, so a copied env file is full
		// of empty strings. Without this, `CONFIG_ROOT=""` resolves to a root of
		// `""` and the operator's only clue is a message about a missing root.
		expect(
			resolvePaths(
				{ CONFIG_ROOT: "", DUCKDB_PATH: "   ", OPS_SCHEMA_PATH: "", OPS_EXCEL_PATH: "  " },
				BASE,
			),
		).toEqual({
			root: join(BASE, "config", "kpis"),
			dataFile: join(BASE, "data", "bi.db"),
			schema: undefined,
			excel: undefined,
		});
	});

	test("base defaults to the process's cwd", () => {
		expect(resolvePaths({}).root).toBe(join(process.cwd(), "config", "kpis"));
		expect(resolvePaths({}).dataFile).toBe(join(process.cwd(), "data", "bi.db"));
	});

	test("env defaults to process.env, and DUCKDB_PATH is read from it", () => {
		// The other seam. Pinned by moving the real variable rather than by reading
		// it, so the case does not depend on whatever the developer's own env holds.
		const real = process.env.DUCKDB_PATH;
		process.env.DUCKDB_PATH = "/from/the/process/env.db";
		try {
			expect(resolvePaths().dataFile).toBe("/from/the/process/env.db");
		} finally {
			if (real === undefined) delete process.env.DUCKDB_PATH;
			else process.env.DUCKDB_PATH = real;
		}
	});

	test("resolving touches no filesystem, so creating the root stays boot's job", () => {
		// The layer root does not exist after being named, which is the state the
		// cold-start signal is read from. A resolver that created it would make that
		// state unreachable, and `ConfigLoader`'s "Configuration root does not exist"
		// would become a line nothing could reach.
		const dir = mkdtempSync(join(tmpdir(), "resolve-paths-"));
		try {
			const paths = resolvePaths({}, join(dir, "app"));
			expect(existsSync(paths.root)).toBe(false);
			expect(existsSync(dirname(paths.dataFile))).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
