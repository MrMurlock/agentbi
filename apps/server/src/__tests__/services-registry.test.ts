/**
 * The process-wide registry.
 *
 * **S2 runs before S1, and the order is load-bearing.** Bun runs every file in one
 * process, so a case that publishes into the real `servicesModule` occupies it for
 * the rest of the run. S2's whole claim is that a test-supplied registry leaves
 * the process-wide one *untouched* — which it can only observe by reading that one
 * and finding it empty. If S1 went first there would be nothing to observe, and
 * the honest fix would be a global reset of the registry, which is precisely the
 * thing whose absence makes S1 possible. The ordering **is** the isolation.
 *
 * That trade is the point rather than a workaround: S1 can use the **real** module
 * precisely because nothing is able to put it back. A global reset would make S1's
 * registry a test double, and then the case would be asserting about an object
 * production does not use — which is the gap the "enforced, by tests" claim would
 * have. (Gate G4 bans the reset's identifier from every code file, so this file
 * names it in prose only; the gate catches a file that spells it, and it caught
 * this one when it first did.)
 */

import { describe, expect, test } from "bun:test";
import type { ConfigLoader } from "config";
import { createServiceRegistry, servicesModule } from "../services";
import type { DataLayer } from "../data-access";

/** Two stand-ins. Neither is ever constructed, so neither needs an engine. */
const dataLayer = {} as DataLayer;
const configLoader = {} as ConfigLoader;

describe("the service registry", () => {
	test("S2: a test-supplied registry leaves the process-wide one untouched", () => {
		// Read **first**, and only to show the real module is still empty: this case
		// runs before S1 precisely so that this is true.
		expect(() => servicesModule.getConfigLoader()).toThrow(/has not been published/);

		const registry = createServiceRegistry();
		registry.publish({ dataLayer, configLoader });

		// Its own instances, by identity rather than by equality.
		expect(registry.getDataLayer()).toBe(dataLayer);
		expect(registry.getConfigLoader()).toBe(configLoader);

		// And the process-wide one is exactly as it was — which is what "no reset" has
		// to mean for the assertion to be worth anything.
		expect(() => servicesModule.getDataLayer()).toThrow(/has not been published/);
		expect(() => servicesModule.getConfigLoader()).toThrow(/has not been published/);
	});

	test("S2: a registry is empty until it is published into, and the message says so", () => {
		// A second one, to show emptiness is per-registry and not a global condition
		// left over from the first.
		const registry = createServiceRegistry();
		expect(() => registry.getDataLayer()).toThrow(/The data layer has not been published/);
		expect(() => registry.getConfigLoader()).toThrow(/The ConfigLoader has not been published/);
		// Partial publication is the normal order — boot publishes each as it builds
		// it — so one being present must not imply the other is.
		registry.publish({ configLoader });
		expect(registry.getConfigLoader()).toBe(configLoader);
		expect(() => registry.getDataLayer()).toThrow(/has not been published/);
	});

	test("S1: a second publish through the REAL servicesModule throws", () => {
		// **The real module**, not a test-supplied one. The requirement is one
		// `ConfigLoader` per process, and the only way to show the real registry
		// enforces it is to make the real registry the thing under test.
		//
		// This occupies `servicesModule` for the rest of the process, and nothing
		// resets it. That is deliberate: it is the strongest statement available that
		// no reset exists, and every other case in the app suite uses its own
		// registry, so nothing is left needing this one.
		servicesModule.publish({ dataLayer, configLoader });

		expect(() => servicesModule.publish({ dataLayer, configLoader })).toThrow(
			/Services have already been published for this process/,
		);

		// ...and the first publish is what stands. A second that *merged* would be a
		// different failure, and one nobody would notice from the outside.
		expect(servicesModule.getConfigLoader()).toBe(configLoader);
		expect(servicesModule.getDataLayer()).toBe(dataLayer);
	});
});
