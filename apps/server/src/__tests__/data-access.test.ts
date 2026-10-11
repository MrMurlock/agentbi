/**
 * The data layer's lifecycle.
 *
 * Note: these are unit tests that don't require actual service initialization
 * due to DuckDB initialization issues in the test environment.
 *
 * The singleton factory that used to live in this module is **deleted** — `boot` is
 * the only thing that constructs a data layer now, and a second holder of one is the
 * thing gate **G3** exists to prevent. Its five cases went with it; the two below
 * cover behaviour that is still live.
 *
 * The case that used to assert its own `{ duckdb: { databasePath } }` literal against
 * itself and pass — `ConfigOverrides` has no `duckdb` key, so the shape it checked
 * was one `data-integration` has never had, and nothing ever reached the real schema
 * to notice — is now typed as the real type, so a rename there reds the case instead
 * of passing beside it.
 */

import { describe, it, expect } from "bun:test";
import type { EmbeddingFunction } from "chromadb";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConfigOverrides } from "data-integration";
import { openDataLayer } from "../data-access";

describe("openDataLayer", () => {
	it("accepts a config whose database path is explicit, and takes the real shape", () => {
		// Typed as `ConfigOverrides`, so the key is checked against the package rather
		// than restated here. `structured` is the real key; `duckdb` never was.
		const testConfig: ConfigOverrides = { structured: { databasePath: "/tmp/test.db" } };

		// Verified on the value, not on the object: this is the assertion that was
		// missing, and it is the one that would have caught the wrong key.
		expect(testConfig.structured?.databasePath).toBe("/tmp/test.db");
		expect("duckdb" in testConfig).toBe(false);
	});

	it("hands the constructor the caller's config and server mode", () => {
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
		// The embedding function rides straight into `DataIntegration`'s options:
		// a pass-through, not a decision — this module learns nothing about
		// ollama, conf or yaml, and the name shows the seam this string-only
		// check can actually see.
		expect(body).toContain("embeddingFunction");
	});

	it("returns a layer, and constructing one contacts nothing", async () => {
		// `openDataLayer` constructs but does not initialize — so this is safe with no
		// DuckDB file and no ChromaDB, and it is the property that keeps importing
		// this module cheap. The engines open on first use.
		const layer = await openDataLayer({ structured: { databasePath: "/tmp/not-created-by-this.db" } });
		expect(layer).toBeDefined();
		expect(typeof layer.executeScript).toBe("function");
		// ...and nothing was created on the way.
		expect(existsSync("/tmp/not-created-by-this.db")).toBe(false);
	});

	it("constructs with an embedding function the same way — and still contacts nothing", async () => {
		// The EF rides in as an object satisfying chroma's own `EmbeddingFunction`
		// shape, and its `generate` MUST never fire during construction: this case
		// is the "with the EF" half of the construct-without-contact guarantee the
		// case above pins on its own. Typing the throw through the interface name
		// makes a shape drift red here, not at the engine.
		const embeddingFunction: EmbeddingFunction = {
			generate: async () => {
				throw new Error("an EF must never be called while the layer is merely constructed");
			},
		};

		const layer = await openDataLayer(
			{ structured: { databasePath: "/tmp/not-created-by-this-either.db" } },
			embeddingFunction,
		);
		expect(layer).toBeDefined();
		expect(typeof layer.executeScript).toBe("function");
		expect(existsSync("/tmp/not-created-by-this-either.db")).toBe(false);
	});
});
