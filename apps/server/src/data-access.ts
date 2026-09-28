/**
 * The data layer's lifecycle.
 *
 * `DataIntegrationFactory` lives here rather than in `src/services/` because
 * `openDataLayer()` and `strictEngines: true` need an owner, and the barrel it used
 * to sit behind is not one: a barrel re-exports, and what owns a lifecycle is the
 * thing that decides when the thing is created and with which settings.
 *
 * `strictEngines: true` is the whole reason this module exists. Server mode opens
 * **both** engines eagerly, so a ChromaDB that is not running fails startup rather
 * than failing the first query that needs it. That is the right default for a
 * server and the wrong one for a unit test, which is why it is a named constant
 * here instead of a literal buried in a `new`.
 */

import { DataIntegration, type ConfigOverrides } from "data-integration";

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
 */
export async function openDataLayer(config: ConfigOverrides): Promise<DataLayer> {
	return new DataIntegration({ config, strictEngines: STRICT_ENGINES });
}

/**
 * The app's single data-layer instance, held here rather than in a barrel.
 *
 * Kept because `ServiceContext` still asks for it, and that class is deleted by the
 * slice that replaces it with `boot`. Nothing new should reach for it: the sanctioned
 * way to reach an instance is `getDataLayer()` from `src/services.ts`, which is
 * what survives.
 */
export class DataIntegrationFactory {
	private static instance: DataLayer | null = null;
	private static config: ConfigOverrides | undefined = undefined;

	static async createInstance(config?: ConfigOverrides): Promise<DataLayer> {
		if (DataIntegrationFactory.instance) {
			return DataIntegrationFactory.instance;
		}
		try {
			const service = await openDataLayer(config ?? {});
			await service.initialize();
			DataIntegrationFactory.instance = service;
			DataIntegrationFactory.config = config;
			return service;
		} catch (error) {
			throw new Error(
				`Failed to create DataIntegration: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	static getInstance(): DataLayer {
		if (!DataIntegrationFactory.instance) {
			throw new Error("DataIntegration not initialized. Call createInstance first.");
		}
		return DataIntegrationFactory.instance;
	}

	static isInitialized(): boolean {
		return DataIntegrationFactory.instance !== null;
	}

	static async closeInstance(): Promise<void> {
		if (!DataIntegrationFactory.instance) return;
		try {
			await DataIntegrationFactory.instance.close();
		} catch (error) {
			console.error("DataIntegration close failed:", error);
		} finally {
			DataIntegrationFactory.instance = null;
			DataIntegrationFactory.config = undefined;
		}
	}

	static async recreateInstance(newConfig?: ConfigOverrides): Promise<DataLayer> {
		await DataIntegrationFactory.closeInstance();
		return DataIntegrationFactory.createInstance(newConfig ?? DataIntegrationFactory.config);
	}

	static getConfig(): ConfigOverrides | undefined {
		return DataIntegrationFactory.config;
	}
}
