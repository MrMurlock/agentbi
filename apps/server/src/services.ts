/**
 * Where a tool gets this process's instances.
 *
 * The requirement is *one `ConfigLoader` per process*, and the mechanism is
 * **module-registry caching, not the garbage collector**: an ES module is
 * evaluated once per module graph, so every importer receives the same binding
 * whatever it does with the value afterwards. The GC is irrelevant, and if it did
 * run the module binding would keep the value alive. Stated so nobody
 * "optimises" this away on GC reasoning.
 *
 * **Nothing is constructed at import time.** `publish` and the two accessors are
 * functions; there is no module-scope `new`. An eager `export const` would mean a
 * tool importing this file *for a type* opens real DuckDB and heartbeats real
 * ChromaDB — and the only automated tripwire in this repository would become
 * infra-dependent. That is the reason this file is a registry and not a
 * convenience export.
 *
 * **Why there is no global test reset.** Isolation comes from the registry being a
 * *value*: `boot(deps, registry = servicesModule)` takes one as a second parameter,
 * and a test supplies its own. A test-supplied registry needs no reset, so a reset
 * would be a second, worse mechanism for the same job — and one whose existence
 * would make the real registry untestable, because a test that mutated global state
 * to assert on it could not also leave it alone for the next test. Its **absence**
 * is what lets S1 publish into the real module.
 *
 * (The forbidden identifier is named in prose nowhere in this file, and that is not
 * an oversight: gate **G4** bans it from every code file in the app, and a file that
 * spells it fails on its own source. The gate is right and this paragraph is the
 * consequence. The name is stated in full in the card and in `docs/`.)
 *
 * The two accessors are the only sanctioned way to reach an instance, and they are
 * the seam a future agent layer will consume. No agent work is in scope.
 */

import type { ConfigLoader } from "config";
import type { DataLayer } from "./data-access";

/**
 * The instances one process is serving.
 *
 * Both keys are optional **because this is a type, not a claim about the boot path.**
 * `boot` publishes both together and `dataLayer` is a required dependency, so no caller
 * needs only one — the original justification ("a caller needing only the loader does
 * not have to have opened the database") was unachievable. What the optionality buys is
 * that each *accessor* can name precisely what is missing, rather than both failing on
 * an absent pair.
 */
export interface Services {
	dataLayer?: DataLayer;
	configLoader?: ConfigLoader;
}

/**
 * A place instances can be published and read back.
 *
 * The interface rather than the module, because that is what makes the
 * process-wide default a *parameter*: production passes the real module and every
 * production call site shares one instance, while a test passes its own object and
 * gets isolation with no reset.
 */
export interface ServiceRegistry {
	/** Record the instances. Throws if anything has already been published. */
	publish(services: Services): void;
	/** The open data layer, or a throw naming what is missing. */
	getDataLayer(): DataLayer;
	/** This process's loader, or a throw naming what is missing. */
	getConfigLoader(): ConfigLoader;
}

function missing(what: string): Error {
	return new Error(
		`${what} has not been published yet. boot() constructs each instance and publishes it as it goes, ` +
			"so reading one before boot has reached it means boot was never called — not that it failed quietly.",
	);
}

function createRegistry(): ServiceRegistry {
	let published: Services | null = null;
	return {
		publish(services: Services): void {
			// **Enforced, not documented.** A second publish would leave two callers
			// holding different instances of the same class, and the process would have
			// exactly the divergence the requirement forbids — with no error to notice
			// it by, which is what `ConfigLoader`'s memoization makes unrecoverable.
			if (published !== null) {
				throw new Error(
					"Services have already been published for this process. One ConfigLoader and one data " +
						"layer per process is the invariant; a second publish would make it two.",
				);
			}
			published = services;
		},
		getDataLayer(): DataLayer {
			if (published?.dataLayer === undefined) {
				throw missing("The data layer");
			}
			return published.dataLayer;
		},
		getConfigLoader(): ConfigLoader {
			if (published?.configLoader === undefined) {
				throw missing("The ConfigLoader");
			}
			return published.configLoader;
		},
	};
}

/**
 * The process-wide registry. This is the object production publishes into and
 * reads from, and it is **the same object every production call site sees** — the
 * requirement, satisfied by module caching rather than by a convention.
 */
export const servicesModule: ServiceRegistry = createRegistry();

/**
 * A registry nobody else can see.
 *
 * For a test that needs instances without occupying the process-wide one. It takes
 * no reset and needs none: a fresh one is a fresh one, and the next test makes
 * another. S2 pins that using one leaves `servicesModule` alone.
 */
export function createServiceRegistry(): ServiceRegistry {
	return createRegistry();
}
