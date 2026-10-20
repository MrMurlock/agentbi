/**
 * Where things live, and where they are not.
 *
 * The resolver is the app's one statement of eleven locations, so its cases are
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
		// CONFIG_ROOT names the CONFIG FOLDER; the layer is the `kpis/` subfolder
		// of it — derived, never hardcoded as `/kpis` inside the package.
		expect(resolvePaths({}, BASE)).toEqual({
			confRoot: join(BASE, "config"),
			root: join(BASE, "config", "kpis"),
			dataFile: join(BASE, "data", "bi.db"),
			schema: undefined,
			excel: undefined,
			docs: undefined,
			prompts: join(BASE, "src", "agents", "prompts"),
			skills: join(BASE, "src", "agents", "skills"),
			reports: join(BASE, "reports"),
			plots: join(BASE, "plots"),
			staticBuild: join(BASE, "..", "frontend", "build"),
		});
	});

	test("the two defaults are the ones the app has always used", () => {
		// Named separately from the shape above because these two strings are the
		// resolver's DEFAULTS (env overrides them; the data-root card routes the
		// operator through the root `.env` — the default itself is deliberately
		// never changed, and these pins hold it still.
		const { root, dataFile, confRoot } = resolvePaths({}, BASE);
		expect(root.endsWith("/config/kpis")).toBe(true);
		expect(dataFile.endsWith("/data/bi.db")).toBe(true);
		// CONFIG_ROOT's MEANING is the config folder — the conf location is the
		// folder the layer sits inside.
		expect(confRoot.endsWith("/config")).toBe(true);
	});

	test("the import inputs have no app-code default: unset reads as undefined", () => {
		// The assertion that would have caught the four deleted literals. A default
		// restored here would resolve against whatever base the process happened to
		// have, which is how a defaulted import-input path came to name a file
		// beside a config root that does not exist.
		const { schema, excel, docs } = resolvePaths({}, BASE);
		expect(schema).toBeUndefined();
		expect(excel).toBeUndefined();
		// The docs import shares the discipline: the company-context default lives
		// in the `db:docs:import` package script, never in app code.
		expect(docs).toBeUndefined();
	});

	test("CONFIG_ROOT and DUCKDB_PATH each win, and independently", () => {
		// Independence is the point: setting one must not move the other, or a
		// caller who configures only the layer root would silently relocate the
		// database too.
		const onlyRoot = resolvePaths({ CONFIG_ROOT: "/mnt/layer" }, BASE);
		// CONFIG_ROOT names the config FOLDER now, so both the derived layer and
		// the conf-location answer flow from the one value:
		expect(onlyRoot.confRoot).toBe("/mnt/layer");
		expect(onlyRoot.root).toBe("/mnt/layer/kpis");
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
				DOCS_IMPORT_PATH: "/srv/docs/company-context",
			},
			BASE,
		);
		expect(paths.schema).toBe("/srv/ops/schema.sql");
		expect(paths.excel).toBe("/srv/ops/export.xlsx");
		// Verbatim, too — normalization is deliberately NOT the resolver's job:
		// the scanner resolves accepted files at scan time, and a rewritten value
		// here would hide a mistyped path from the operator's error message.
		expect(paths.docs).toBe("/srv/docs/company-context");
	});

	test("a blank value reads as unset, for all five", () => {
		// The root `.example_env` ships its unconfigured keys as `KEY=""`, so a
		// copied env file is full of empty strings. Without this, `CONFIG_ROOT=""`
		// would resolve to a root of `""` and the operator's only clue is a message
		// about a missing root.
		expect(
			resolvePaths(
				{ CONFIG_ROOT: "", DUCKDB_PATH: "   ", OPS_SCHEMA_PATH: "", OPS_EXCEL_PATH: "  ", DOCS_IMPORT_PATH: "\t" },
				BASE,
			),
		).toEqual({
			confRoot: join(BASE, "config"),
			root: join(BASE, "config", "kpis"),
			dataFile: join(BASE, "data", "bi.db"),
			schema: undefined,
			excel: undefined,
			docs: undefined,
			prompts: join(BASE, "src", "agents", "prompts"),
			skills: join(BASE, "src", "agents", "skills"),
			reports: join(BASE, "reports"),
			plots: join(BASE, "plots"),
			staticBuild: join(BASE, "..", "frontend", "build"),
		});
	});

	test("DOCS_IMPORT_PATH wins independently of the other keys", () => {
		// The newest key obeys the same independence the older import keys have:
		// setting it must not move the layer root or the database file.
		const paths = resolvePaths({ DOCS_IMPORT_PATH: "/mnt/corpus" }, BASE);
		expect(paths.docs).toBe("/mnt/corpus");
		expect(paths.root).toBe(join(BASE, "config", "kpis"));
		expect(paths.dataFile).toBe(join(BASE, "data", "bi.db"));
		expect(paths.schema).toBeUndefined();
		expect(paths.excel).toBeUndefined();
	});

	test("PROMPTS_PATH and SKILLS_PATH mount the agent content; defaults are the tracked trees", () => {
		// slice 2's mounts: the operator's prod answers point the two
		// agent-content roots at `data/config`, and each wins independently —
		// setting one must not move the other (the same independence the older
		// import keys have).
		const both = resolvePaths({ PROMPTS_PATH: "/mnt/mounted/prompts", SKILLS_PATH: "/mnt/mounted/skills" }, BASE);
		expect(both.prompts).toBe("/mnt/mounted/prompts");
		expect(both.skills).toBe("/mnt/mounted/skills");
		// And the mount of one does not relocate the other, the layer, or the DB.
		expect(resolvePaths({ PROMPTS_PATH: "/mnt/mounted/prompts" }, BASE).skills).toBe(join(BASE, "src", "agents", "skills"));
		expect(resolvePaths({ SKILLS_PATH: "/mnt/mounted/skills" }, BASE).prompts).toBe(join(BASE, "src", "agents", "prompts"));
		expect(resolvePaths({ SKILLS_PATH: "/mnt/mounted/skills" }, BASE).root).toBe(join(BASE, "config", "kpis"));
	});

	test("the SPA build dir is the ninth derived answer: skills-style join, NOT env-overridable", () => {
		// frontend-03: the built frontend is joined like `skills` — repo content
		// derived from `base` (`apps/server/../frontend/build`), and no env key
		// moves it: an operator variable could only name a stale or vendored
		// tree, and the resolver's derivation discipline holds (also because no
		// such key is READ here, asserted with a plausible variable spelled).
		const paths = resolvePaths({ STATIC_BUILD_DIR: "/srv/stale-build" }, BASE);
		expect(paths.staticBuild).toBe(join(BASE, "..", "frontend", "build"));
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
			expect(existsSync(paths.confRoot)).toBe(false);
			expect(existsSync(dirname(paths.dataFile))).toBe(false);
			// Same discipline for the derived reports and plots answers: the tool
			// creates the directory on demand at write time — a resolver that
			// pre-created either would pass every literal above while breaking
			// the "touches nothing" charter this case exists to hold. And the
			// ninth answer too: the build dir is created by `bun run build`, the
			// resolver only NAMES it (its absence is static.ts's remedy state).
			expect(existsSync(paths.reports)).toBe(false);
			expect(existsSync(paths.plots)).toBe(false);
			// And the two agent-content roots: the mounts are named, never
			// created — the tracked fallbacks are booted read-only, and a
			// resolver that pre-created either would pass the literals above.
			expect(existsSync(paths.prompts)).toBe(false);
			expect(existsSync(paths.skills)).toBe(false);
			expect(existsSync(paths.staticBuild)).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
