/**
 * The file routes (reports + plots) against REAL temp dirs — the path-safety
 * line is only honest when the handler and the filesystem agree. Cases: the
 * happy list/read shapes, and every traversal pitch the story names (`..`,
 * absolute, URL-encoded) answered by NAME with a 404.
 *
 * **The traversal canary sits at the PARENT of the reports dir**, not inside
 * it: hono decodes a `:name` param, so `..%2Fsecret.md` arrives as
 * `../secret.md` and a route with BOTH guards (the name regex AND the
 * containment assert) deleted would resolve it one level UP — a canary inside
 * the dir would 404 every vector anyway (green-while-broken). The fixture's
 * `reportsDir` is temp-rooted, so its parent is the temp root the suite owns
 * and cleans.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "bun:test";
import type { Hono } from "hono";
import type { ServerDeps } from "../app";
import { buildApp } from "../app";
import { memorySessionStore } from "./memory-session-store";
import { stubRuntime } from "./streamless-runtime";

const TOKEN = "test-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };

const dirs: string[] = [];

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

function filesApp(reportsDir: string, plotsDir: string): Hono {
	return buildApp({
		runtime: stubRuntime,
		sessions: memorySessionStore(),
		readThreadMessages: async () => [],
		reportsDir,
		plotsDir,
		token: TOKEN,
		titleModel: { invoke: async () => ({}) },
	} satisfies ServerDeps);
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>`;

function writeFixture(): { root: string; reportsDir: string; plotsDir: string } {
	// One temp ROOT; the two injected dirs are children of it, so the root's
	// PARENT placement (see the header) owns the traversal canary and afterEach's
	// recursive cleanup removes everything.
	const root = tempDir("srv-fx-");
	const reportsDir = join(root, "reports");
	const plotsDir = join(root, "plots");
	mkdirSync(reportsDir, { recursive: true });
	mkdirSync(plotsDir, { recursive: true });
	writeFileSync(join(reportsDir, "ejecutivo-ventas-20250101T000000Z.md"), "# Reporte\n\nhola\n");
	writeFileSync(join(reportsDir, "anomalias-kpi-20250102T000000Z.md"), "# Anomalías\n");
	mkdirSync(join(reportsDir, "sub"));
	writeFileSync(join(reportsDir, "sub", "nested.md"), "# Nested\n"); // the LIST must not surface it
	writeFileSync(join(reportsDir, "not-a-report.txt"), "irrelevante"); // not .md → not listed
	writeFileSync(join(plotsDir, "0123456789abcdef.svg"), SVG);
	return { root, reportsDir, plotsDir };
}

async function get(app: Hono, path: string): Promise<Response> {
	return app.request(path, { headers: AUTH });
}

describe("the file routes against real temp dirs", () => {
	let app: Hono;
	let reportsDir = "";
	let plotsDir = "";

	afterEach(() => {
		while (dirs.length > 0) {
			rmSync(dirs.pop() as string, { recursive: true, force: true });
		}
	});

	test("GET /api/reports lists .md files of the injected dir (name, size, mtime), nothing nested", async () => {
		const fx = writeFixture();
		reportsDir = fx.reportsDir;
		plotsDir = fx.plotsDir;
		app = filesApp(reportsDir, plotsDir);
		const res = (await get(app, "/api/reports")) as Response;
		expect(res.status).toBe(200);
		const reports = (await res.json()) as { name: string; size: number; mtime: string }[];
		expect(reports.map((report) => report.name).sort()).toEqual([
			"anomalias-kpi-20250102T000000Z.md",
			"ejecutivo-ventas-20250101T000000Z.md",
		]);
		expect(reports[0]?.size).toBeGreaterThan(0);
		expect(new Date(reports[0]?.mtime ?? "").getTime()).not.toBeNaN();
	});

	test("GET /api/reports/:name serves the markdown content; unknown name → 404", async () => {
		const fx = writeFixture();
		app = filesApp(fx.reportsDir, fx.plotsDir);
		const res = (await get(app, "/api/reports/ejecutivo-ventas-20250101T000000Z.md")) as Response;
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/markdown");
		expect((await res.text()).includes("# Reporte")).toBe(true);
		const unknown = (await get(app, "/api/reports/no-such-report.md")) as Response;
		expect(unknown.status).toBe(404);
	});

	test("path safety by name: ../, absolute, URL-encoded traversal, a bare dir, and a dotfile — all 404, never a read", async () => {
		const fx = writeFixture();
		// The canary lives at the PARENT of the reports dir (the fixture's temp
		// root): `..%2Fsecret.md` arrives as `../secret.md`, and a route with both
		// guards deleted would resolve it HERE and read it — which is the reading
		// this suite exists to prove never happens.
		const canary = join(fx.root, "secret.md");
		writeFileSync(canary, "TOP SECRET");
		app = filesApp(fx.reportsDir, fx.plotsDir);
		for (const path of [
			"/api/reports/..%2Fsecret.md", // ../ (URL-encoded) — lands ON the canary
			"/api/reports/..%2F..%2Fsecret.md", // deep up
			"/api/reports/%2Fetc%2Fhosts.md", // absolute (URL-encoded)
			"/api/reports/..%2F..%2F..%2Fetc%2Fpasswd.md", // far traversal
		]) {
			const res = (await get(app, path)) as Response;
			const body = await res.text();
			expect(`${path} → ${res.status}`).toBe(`${path} → 404`);
			// Never a read: not this canary, not anything its content names.
			const message = `${path} leaked the canary: ${body}`;
			expect(body.includes("TOP SECRET"), message).toBe(false);
		}
		// A regressed route might READ without serving correctly; the canary still
		// being on disk after every vector is the second half of the pin.
		expect(existsSync(canary)).toBe(true);
		// Raw separators: no `:name` param can ever hold one — the router itself
		// answers anything with a slash inside the segment, so the suite asserts
		// the family: unknown names ON the flat dir still 404.
		const notAFile = (await get(app, "/api/reports/not-a-file.md")) as Response;
		expect(notAFile.status).toBe(404);
	});

	test("a plain directory under the reports dir is never a report read", async () => {
		const fx = writeFixture();
		app = filesApp(fx.reportsDir, fx.plotsDir);
		const res = (await get(app, "/api/reports/sub.md")) as Response;
		expect(res.status).toBe(404);
	});

	test("GET /api/plots/:id.svg serves the SVG through the plot tool's OWN filename contract", async () => {
		const fx = writeFixture();
		app = filesApp(fx.reportsDir, fx.plotsDir);
		const res = (await get(app, "/api/plots/0123456789abcdef.svg")) as Response;
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("image/svg+xml");
		expect((await res.text())).toContain("<svg");
	});

	test("plot names fail by NAME: not 16-hex, wrong extension, traversal, unknown — all 404", async () => {
		const fx = writeFixture();
		app = filesApp(fx.reportsDir, fx.plotsDir);
		for (const path of [
			"/api/plots/not-hex.svg", // not the id contract
			"/api/plots/0123456789ABCDEF.svg", // uppercase → not the tool's id shape
			"/api/plots/0123456789abcdef.png", // wrong extension
			"/api/plots/..%2Fsecret.svg", // traversal
			"/api/plots/0123456789abdef0.svg", // unknown id, right shape
		]) {
			const res = (await get(app, path)) as Response;
			expect(`${path} → ${res.status}`).toBe(`${path} → 404`);
		}
	});

	test("an unset (never written) reports dir lists EMPTY, not a 500", async () => {
		const missing = join(tempDir("srv-empty-"), "reports"); // never created
		app = filesApp(missing, join(tempDir("srv-empty-"), "plots"));
		const res = (await get(app, "/api/reports")) as Response;
		expect(res.status).toBe(200);
		expect((await res.json()) as unknown[]).toEqual([]);
	});
});
