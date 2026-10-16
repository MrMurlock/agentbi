/**
 * The slice-3 state-module tests: the reports composition over the seam —
 * newest-first hydration with the pinned display derivation (raw-name
 * fallback INCLUDED), the shared keyed content cache (no double fetch,
 * honest error for unknown names), and the preview drawer's open/close
 * face. Same harness rule as the other state suites: bun runs this WITHOUT
 * the svelte compiler, so the `$state` stub is installed BEFORE the rune
 * module loads — reactivity compiles in under vite, the LOGIC is pinned here.
 */

import { describe, expect, test } from "bun:test";
import { createMockApi } from "../api/mock/mock-api.js";
import type { AgentBIApi, ReportSummary } from "../api/types.js";
import type { TokenStorage } from "./auth.svelte.js";

(globalThis as Record<string, unknown>).$state ??= <T,>(value: T): T => value;

const { createReportsState } = await import("./reports.svelte.js");
const { createAuthState, TOKEN_STORAGE_KEY } = await import("./auth.svelte.js");

/** A counting fake over the REAL fixture set: one garbage name rides alongside conforming ones. */
function fakeApi(): { api: AgentBIApi; getReportCalls: () => number } {
	let calls = 0;
	const api: AgentBIApi = {
		...createMockApi(),
		async getReports() {
			const known = await createMockApi().getReports();
			const garbage: ReportSummary = {
				name: "radio-informe-faltante-20260101T000000Z.md", // unknown class, conforming tail
				size: 10,
				mtime: "2026-01-01T00:00:00.000Z",
			};
			return [...known, garbage];
		},
		async getReport(name) {
			calls += 1;
			return createMockApi().getReport(name);
		},
	};
	return { api, getReportCalls: () => calls };
}

const GARBAGE_NAME = "radio-informe-faltante-20260101T000000Z.md";
const TOP_NAME = "ejecutivo-cartera-vencimientos-semana-20260928T102411Z.md";

describe("reports state · the shape the views bind to", () => {
	test("the list hydrates newest first, every row display-parsed; the garbage row shows its raw name", async () => {
		const { api } = fakeApi();
		const reports = createReportsState(api);
		await reports.ensureReports();
		expect(reports.loading).toBe(false);
		expect(reports.rows.length).toBe(5);
		expect(reports.rows[0]?.name).toBe(TOP_NAME);
		expect(reports.rows[0]?.display).toEqual({
			reportClass: "ejecutivo",
			title: "Cartera Vencimientos Semana",
			stamp: "20260928T102411Z",
		});
		const garbage = reports.rows.find((row) => row.name === GARBAGE_NAME);
		expect(garbage).toBeDefined();
		expect(garbage!.display).toBeNull(); // parse-null → the raw name IS the display
	});

	test("openPreview loads the content once; drawer and full view read the SAME cache entry", async () => {
		const { api, getReportCalls } = fakeApi();
		const reports = createReportsState(api);
		await reports.ensureReports();

		// The full view route's keyed request comes FIRST here, as it might.
		await reports.ensure(TOP_NAME);
		expect(reports.content(TOP_NAME)?.status).toBe("ready");
		expect(reports.content(TOP_NAME)?.markdown).toContain("## Gráficos");

		reports.openPreview(TOP_NAME);
		expect(reports.previewName).toBe(TOP_NAME);
		expect(getReportCalls()).toBe(1); // one fetch per name per page life — the load was shared
		expect(reports.preview?.markdown).toBe(reports.content(TOP_NAME)?.markdown);

		reports.closePreview();
		expect(reports.previewName).toBeNull();
		expect(reports.preview).toBeNull();
		// closing does not evict the cache: reopening is not a second fetch
		reports.openPreview(TOP_NAME);
		expect(getReportCalls()).toBe(1);
		expect(reports.preview?.status).toBe("ready");
		reports.closePreview();
	});

	test("an unknown name is the honest error state — content acknowledges the miss, markdown stays null", async () => {
		const { api } = fakeApi();
		const reports = createReportsState(api);
		await reports.ensure("no-existe-20260101T000000Z.md");
		const content = reports.content("no-existe-20260101T000000Z.md");
		expect(content?.status).toBe("error");
		expect(content?.markdown).toBeNull();
		expect(content?.error).toContain("no-existe-20260101T000000Z.md");
	});

	test("ensureReports hydrates once; refreshReports refetches into the same reactive rows", async () => {
		const { api } = fakeApi();
		const reports = createReportsState(api);
		await reports.ensureReports();
		await reports.ensureReports(); // idempotent across mount effects
		expect(reports.rows.length).toBe(5);
		await reports.refreshReports();
		expect(reports.rows.length).toBe(5);
	});
});

/* ————— slice 2: the staleness sweep (clearErrorEntries) ————— */

/** Let queued microtasks flow before asserting on fire-and-forget fills. */
function settle(ms = 4): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A counting fake over the REAL fixture set: the first fetch of `poisonName` fails (the 401-shaped poison), the rest answer from the mock. */
function flappableApi(poisonName = POISONED): { api: AgentBIApi; callsFor(name: string): number } {
	const base = createMockApi();
	const calls = new Map<string, number>();
	return {
		api: {
			...base,
			async getReport(name: string) {
				calls.set(name, (calls.get(name) ?? 0) + 1);
				if (name === poisonName && (calls.get(name) ?? 0) === 1) {
					throw new Error("Token inválido o ausente (401).");
				}
				return base.getReport(name);
			},
		},
		callsFor: (name: string) => calls.get(name) ?? 0,
	};
}

const POISONED = TOP_NAME;

describe("reports state · the staleness sweep (clearErrorEntries)", () => {
	test("a 401-poisoned entry is forgotten by the sweep and gets ONE fresh attempt on its next access", async () => {
		const { api, callsFor } = flappableApi();
		const reports = createReportsState(api);
		await reports.ensure(POISONED);
		expect(reports.content(POISONED)?.status).toBe("error"); // the settled honey state

		reports.clearErrorEntries();

		expect(reports.content(POISONED)).toBeNull(); // swept
		expect(callsFor(POISONED)).toBe(1); // the sweep itself fetched NOTHING — no automatic retry, no loop

		await reports.ensure(POISONED); // the user's next access = one fresh attempt
		expect(reports.content(POISONED)?.status).toBe("ready"); // and it lands
		expect(callsFor(POISONED)).toBe(2);
	});

	test("ready entries and the row list survive the sweep untouched", async () => {
		// The poison hits a name this test never reads: everything here stays good.
		const { api, callsFor } = flappableApi("descarte");
		const reports = createReportsState(api);
		await reports.ensureReports();
		const rowsBefore = [...reports.rows];
		await reports.ensure(TOP_NAME);
		const ready = reports.content(TOP_NAME);

		reports.clearErrorEntries();

		expect(reports.content(TOP_NAME)).toBe(ready); // same entry, same content
		expect(callsFor(TOP_NAME)).toBe(1); // no refetch for good content
		expect(reports.rows).toEqual(rowsBefore); // the row list is NOT the sweep's subject
	});

	test("an in-flight loading entry survives the sweep and lands once, not twice", async () => {
		let release!: (value: string) => void;
		const base = createMockApi();
		let calls = 0;
		const api: AgentBIApi = {
			...base,
			async getReport(name: string) {
				calls += 1;
				if (name !== TOP_NAME) return base.getReport(name);
				return new Promise<string>((resolve) => {
					release = resolve;
				});
			},
		};
		const reports = createReportsState(api);
		const pending = reports.ensure(TOP_NAME); // loading, held
		reports.clearErrorEntries(); // a sweep DURING the flight touches nothing
		expect(reports.content(TOP_NAME)?.status).toBe("loading");

		release("");
		await pending;
		expect(reports.content(TOP_NAME)?.status).toBe("ready");
		expect(calls).toBe(1); // the flight was never restarted
	});

	test("an open preview drawer caught by the sweep is the entry's own next access: refetched once, in place", async () => {
		const { api, callsFor } = flappableApi();
		const reports = createReportsState(api);
		reports.openPreview(POISONED); // calls #1 → the drawer settles on the poisoned entry
		await settle();
		expect(reports.content(POISONED)?.status).toBe("error");
		expect(reports.previewName).toBe(POISONED);

		reports.clearErrorEntries();
		await settle(); // the open drawer's ONE fresh attempt, kicked off by the sweep

		expect(callsFor(POISONED)).toBe(2);
		expect(reports.content(POISONED)?.status).toBe("ready"); // the drawer reads fresh content, no blank body
	});
});

/* ————— fix slice 5: the reports first-hydrate failure surface (review amendment 2) ————— */

/** The offline Map storage the auth fakes run over — same as the chat suite's. */
function authStorage(initial?: Record<string, string>): TokenStorage {
	const map = new Map<string, string>(Object.entries(initial ?? {}));
	return {
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => void map.set(key, value),
		removeItem: (key) => void map.delete(key),
	};
}

/** The mock's fixtures behind a getReports that fails until `healthy` flips. */
function flappyListApi(): { api: AgentBIApi; healthy: (up: boolean) => void } {
	const base = createMockApi();
	let healthy = false;
	const api: AgentBIApi = {
		...base,
		getReports() {
			if (!healthy) return Promise.reject(new Error("el servidor no responde"));
			return base.getReports();
		},
	};
	return { api, healthy: (up: boolean) => void (healthy = up) };
}

describe("reports state · the listError hydrate-failure surface (fix-slice-5)", () => {
	test("a hydrate failure surfaces honestly: listError set, loading flips FALSE (skeletons stop), and the script-level void site sees NO rejection", async () => {
		const { api, healthy } = flappyListApi();
		const reports = createReportsState(api);

		// THE assert the call-site safety rides (reports-list.svelte:15 stays
		// `void`): the call RESOLVES — the state-owned catch keeps the
		// rejection away from the fire-and-forget site entirely.
		await reports.ensureReports();

		expect(reports.listError).toBe("el servidor no responde");
		expect(reports.loading).toBe(false); // no perpetual skeletons
		expect(reports.rows).toEqual([]);

		// Recovery: a failed hydrate left `hydrated` false, so the next real
		// access (a view remount, a rehydrate after a token submit) is ONE
		// fresh attempt, which lands the list and retires the line.
		healthy(true);
		await reports.ensureReports();
		expect(reports.listError).toBeNull();
		const mockRows = await createMockApi().getReports();
		expect(reports.rows.map((row) => row.name).sort()).toEqual(mockRows.map((row) => row.name).sort());
		expect(reports.loading).toBe(false);
	});

	test("a 401-owned hydrate failure: the dialog claims it and NO listError surface is minted; skeletons still stop", async () => {
		const base = createMockApi();
		const auth = createAuthState(authStorage({ [TOKEN_STORAGE_KEY]: "tok-expirado" }));
		const api: AgentBIApi = {
			...base,
			getReports() {
				// The REAL wrapper's ordering: the hook fires BEFORE the
				// rejection settles, so the catch reads an already-visible dialog.
				auth.onUnauthorized();
				return Promise.reject(new Error("Unauthorized"));
			},
		};
		const reports = createReportsState(api, auth);

		await reports.ensureReports();

		expect(auth.status).toBe("invalid");
		expect(auth.dialogOwnsFailure()).toBe(true);
		expect(reports.listError).toBeNull(); // the dialog owns the 401 — no second surface
		expect(reports.loading).toBe(false);
	});

	test("refreshReports is the surface-and-rethrow PRIMITIVE; a successful refresh clears the line", async () => {
		const { api, healthy } = flappyListApi();
		const reports = createReportsState(api);

		await reports.ensureReports();
		expect(reports.listError).toBe("el servidor no responde");

		// The primitive itself rethrows honestly (its `void` callers all ride
		// `ensureReports`' tolerant catch instead — no production void site
		// calls refreshReports):
		await expect(reports.refreshReports()).rejects.toThrow("el servidor no responde");
		expect(reports.listError).toBe("el servidor no responde");

		// A successful refresh is the truth: the stale failure line goes.
		healthy(true);
		await reports.refreshReports();
		expect(reports.listError).toBeNull();
	});
});
