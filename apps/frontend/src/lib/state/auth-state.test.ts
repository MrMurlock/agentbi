/**
 * The slice-2 auth state suite: token storage, the dialog rune transitions,
 * the idempotent open, and the card-pinned wiring pins — `submit` runs the
 * registered rehydrate hook EXACTLY ONCE (and an empty clear-sub runs none),
 * and `onUnauthorized` flips the dialog state SYNCHRONOUSLY, decided by
 * token presence, idempotent while the dialog is visible.
 *
 * Same harness rule as the other state suites: bun runs this WITHOUT the
 * svelte compiler, so the `$state` stub is installed BEFORE the rune module
 * loads (and a Map-backed fake storage rides in, since `localStorage`
 * belongs to the browser).
 */

import { describe, expect, test } from "bun:test";
import type { TokenStorage } from "./auth.svelte.js";

(globalThis as Record<string, unknown>).$state ??= <T,>(value: T): T => value;

const { createAuthState, TOKEN_STORAGE_KEY } = await import("./auth.svelte.js");

/** A Map-backed storage fake plus a live read of what it holds. */
function fakeStorage(initial?: Record<string, string>): TokenStorage & { pick(): unknown } {
	const map = new Map<string, string>(Object.entries(initial ?? {}));
	return {
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => void map.set(key, value),
		removeItem: (key) => void map.delete(key),
		pick: () => map.get(TOKEN_STORAGE_KEY),
	};
}

describe("auth state · the token storage", () => {
	test("a fresh state starts hidden with no token", () => {
		const auth = createAuthState(fakeStorage());
		expect(auth.status).toBe("hidden");
		expect(auth.token).toBeNull();
	});

	test("submit stores the token verbatim under AGENTBI_TOKEN; the read is live", () => {
		const storage = fakeStorage();
		const auth = createAuthState(storage);
		auth.submit("tok-123");
		expect(storage.pick()).toBe("tok-123");
		expect(auth.token).toBe("tok-123");
	});

	test("the storage round-trip survives a fresh state instance (the page-reload world)", () => {
		const storage = fakeStorage();
		createAuthState(storage).submit("tok-recargado");
		const afterReload = createAuthState(storage);
		expect(afterReload.token).toBe("tok-recargado");
	});

	test("submit trims the pasted value — whitespace is never token content", () => {
		const storage = fakeStorage();
		const auth = createAuthState(storage);
		auth.submit("  tok-789   ");
		expect(storage.pick()).toBe("tok-789");
	});
});

describe("auth state · the dialog state machine", () => {
	test("open('required') when no token exists; open is IDEMPOTENT while visible — no overwrite", () => {
		const auth = createAuthState(fakeStorage());
		auth.open("required");
		expect(auth.status).toBe("required");
		expect(auth.dialogOwnsFailure()).toBe(true);
		// A concurrent second hook (or a differently-shaped one) must never
		// blind-side the user mid-typing by resetting the dialog's state.
		auth.open("invalid");
		expect(auth.status).toBe("required");
	});

	test("with a token present, a 401-shaped failure is 'invalid'", () => {
		const auth = createAuthState(fakeStorage());
		auth.submit("tok-420");
		auth.open("invalid");
		expect(auth.status).toBe("invalid");
	});

	test("a valid submit closes the dialog; dialogOwnsFailure flips back to false", () => {
		const auth = createAuthState(fakeStorage());
		auth.open("required");
		auth.submit("tok-fin");
		expect(auth.status).toBe("hidden");
		expect(auth.dialogOwnsFailure()).toBe(false);
	});

	test("an empty submit CLEARS the stored token, stays open on 'required', and runs no hydration", () => {
		const storage = fakeStorage();
		const auth = createAuthState(storage);
		let rehydrates = 0;
		auth.submit("tok-quemado");
		auth.onRehydrate = () => {
			rehydrates += 1;
		};
		auth.submit("");
		expect(storage.pick()).toBeUndefined(); // the ONLY clear path
		expect(auth.token).toBeNull();
		expect(auth.status).toBe("required"); // honest: a token-less app cannot hydrate
		expect(rehydrates).toBe(0);
	});
});

describe("auth state · submit → the registered rehydrate hook", () => {
	test("submit runs the hook EXACTLY ONCE per stored submit — never zero, never duplicated", () => {
		const auth = createAuthState(fakeStorage());
		const seen: number[] = [];
		auth.onRehydrate = () => void seen.push(seen.length + 1);
		auth.submit("tok-1");
		auth.submit("tok-2");
		expect(seen).toEqual([1, 2]);
	});

	test("a submit with no hook registered still stores and closes (the hook is optional wiring)", () => {
		const storage = fakeStorage();
		const auth = createAuthState(storage);
		expect((): void => auth.submit("tok-precoz")).not.toThrow();
		expect(storage.pick()).toBe("tok-precoz");
		expect(auth.status).toBe("hidden");
	});
});

describe("auth state · onUnauthorized — the wrapper's 401 hook", () => {
	test("no token stored → the SYNCHRONOUS 'required' flip (the missing-token-as-401 path)", () => {
		const auth = createAuthState(fakeStorage());
		auth.onUnauthorized();
		expect(auth.status).toBe("required"); // flipped in the same tick — no settling needed
	});

	test("a token present → 'invalid', synchronous too", () => {
		const auth = createAuthState(fakeStorage());
		auth.submit("tok-malo");
		auth.onUnauthorized();
		expect(auth.status).toBe("invalid");
	});

	test("idempotent: successive hooks on a visible dialog change nothing", () => {
		const auth = createAuthState(fakeStorage());
		auth.submit("tok-duplicado");
		auth.onUnauthorized();
		auth.onUnauthorized();
		auth.onUnauthorized();
		expect(auth.status).toBe("invalid");
	});
});
