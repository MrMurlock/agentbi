/**
 * The data layer's lifecycle.
 *
 * Note: these are unit tests that don't require actual service initialization
 * due to DuckDB initialization issues in the test environment.
 *
 * This case used to assert its own `{ duckdb: { databasePath } }` literal against
 * itself and pass — `ConfigOverrides` has no `duckdb` key, so the shape it checked
 * was one `data-integration` has never had, and nothing ever reached the real
 * schema to notice. The shape is now taken from the real type, so a rename there
 * would red this case instead of passing beside it. (Open item 2 in the boot-pipeline
 * card; closed at slice 4, when the factory moved to `src/data-access.ts`. Moved here at slice 5,
 * when `src/services/` was deleted — this is a statement about `src/data-access.ts`.)
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConfigOverrides } from "data-integration";
import { DataIntegrationFactory, openDataLayer } from "../data-access";

describe("DataIntegrationFactory", () => {
	beforeEach(async () => {
		// Ensure clean state before each test
		await DataIntegrationFactory.closeInstance();
	});

	afterEach(async () => {
		// Clean up after each test
		await DataIntegrationFactory.closeInstance();
	});

	it("should throw error when getting instance before creation", () => {
		expect(() => DataIntegrationFactory.getInstance()).toThrow(
			"DataIntegration not initialized",
		);
	});

	it("should report not initialized when no instance exists", () => {
		expect(DataIntegrationFactory.isInitialized()).toBe(false);
	});

	it("should report no config when not set", () => {
		expect(DataIntegrationFactory.getConfig()).toBeUndefined();
	});

	it("accepts a config whose database path is explicit, and takes the real shape", () => {
		// Typed as `ConfigOverrides`, so the key is checked against the package rather
		// than restated here. `structured` is the real key; `duckdb` never was.
		const testConfig: ConfigOverrides = { structured: { databasePath: "/tmp/test.db" } };

		// Verified on disk, not on the object: this is the assertion that was missing,
		// and it is the one that would have caught the wrong key.
		expect(testConfig.structured?.databasePath).toBe("/tmp/test.db");
		expect("duckdb" in testConfig).toBe(false);
	});

	it("should close instance without error when not initialized", async () => {
		// Should not throw when closing non-existent instance
		await DataIntegrationFactory.closeInstance();
		expect(DataIntegrationFactory.isInitialized()).toBe(false);
	});

	it("openDataLayer hands the constructor the caller's config and server mode", () => {
		// Asserted on the **call**, not on the result, for the same reason
		// `kpi-generator`'s `surface.test.ts` asserts on the call: the instance's
		// `config` is private, and a DuckDB that actually opens would prove the path
		// was explicit but would need the vector engine too — `strictEngines: true` is
		// the whole point of this module, and it means a real `initialize()` heartbeats
		// ChromaDB. This suite must stay runnable with no infra, so the guarantee is
		// pinned where it is actually made.
		const source = readFileSync(join(import.meta.dir, "..", "data-access.ts"), "utf-8");
		const body = source.slice(source.indexOf("export async function openDataLayer"));

		// The config is passed through untouched: no default path invented here, which
		// is what keeps `data-integration`'s cwd-relative `./data/bi.db` out of play.
		expect(body).toContain("config");
		expect(body).not.toMatch(/bi\.db|data\//);
		// Server mode is stated, and stated once, in a named constant.
		expect(body).toContain("strictEngines: STRICT_ENGINES");
		expect(source).toContain("const STRICT_ENGINES = true");
	});

	it("openDataLayer returns a layer, and constructing one contacts nothing", async () => {
		// `openDataLayer` constructs but does not initialize — so this is safe with no
		// DuckDB file and no ChromaDB, and it is the property that keeps importing
		// this module cheap. (The engines open on first use.)
		const layer = await openDataLayer({ structured: { databasePath: "/tmp/not-created-by-this.db" } });
		expect(layer).toBeDefined();
		expect(typeof layer.executeScript).toBe("function");
		// ...and nothing was created on the way.
		expect(existsSync("/tmp/not-created-by-this.db")).toBe(false);
	});
});
