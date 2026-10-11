/**
 * The data layer's lifecycle.
 *
 * `openDataLayer()` and `strictEngines: true` live here rather than in the composition
 * barrel, because a barrel re-exports and what owns a lifecycle is the thing that
 * decides when the thing is created and with which settings. The singleton factory
 * that used to sit here is **deleted**: `boot` is the only constructor of a data layer
 * now, and a second holder of one was the thing gate **G3** exists to prevent.
 *
 * `strictEngines: true` is the whole reason this module exists. Server mode opens
 * **both** engines eagerly, so a ChromaDB that is not running fails startup rather
 * than failing the first query that needs it. That is the right default for a
 * server and the wrong one for a unit test, which is why it is a named constant
 * here instead of a literal buried in a `new`.
 */

import { DataIntegration, type ConfigOverrides } from "data-integration";
// chromadb is the EF's same type authority data-integration itself uses (it re-exports
// that symbol from its chroma engine); importing the type here adds no second identity.
import type { EmbeddingFunction } from "chromadb";

/**
 * An opened data layer.
 *
 * **The same object as `DataIntegration`, under the name this app gives it** — not
 * a narrower interface. It is named so that call sites read as "the data layer"
 * rather than as a package constructor, and so there is one place to widen if a
 * future tool needs a subset. Nothing should be built on the assumption that this
 * type hides part of `DataIntegration`'s surface: it does not.
 */
export type DataLayer = DataIntegration;

/**
 * Server mode: both engines open eagerly, and a missing ChromaDB fails startup.
 *
 * Named rather than inlined so the reason and the consequence are attached to the
 * setting, and so a future non-server mode is a parameter here rather than a second
 * construction site.
 */
const STRICT_ENGINES = true;

/**
 * Open the data layer the way this app opens it.
 *
 * The database path is **always explicit** and never defaulted from
 * `data-integration`'s relative `./data/bi.db`, which resolves against the
 * process's cwd and therefore names a different file depending on who started the
 * process — one of which would silently open an empty database. `resolvePaths()`
 * owns that path; this function is handed it.
 *
 * `embeddingFunction` is a **pass-through, not a decision**: the EF was built at
 * composition (`main.ts`, from the conf) and this module learns nothing about
 * ollama, conf or yaml. Omitted — or built from a conf with no embeddings
 * section, which builds exactly this — means the chroma default-EF fallback
 * applies at `initialize()`, byte-identical to before the parameter existed.
 */
export async function openDataLayer(
	config: ConfigOverrides,
	embeddingFunction?: EmbeddingFunction,
): Promise<DataLayer> {
	return new DataIntegration({ config, strictEngines: STRICT_ENGINES, embeddingFunction });
}
