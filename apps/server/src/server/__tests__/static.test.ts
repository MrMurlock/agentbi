/**
 * The static routes against a REAL temp build dir — the same posture the
 * files.ts suite proved containment with, mirrored for the SPA. Case groups
 * follow the card's six scenario classes: MIME + cache, the path-shaped
 * fallback, the extension-locked 404, the missing dir at both edges (fresh
 * clone, interrupted index), the traversal matrix (canary at the PARENT of
 * the build dir), the `/api` decline in BOTH build states, router precedence
 * (concrete `/api` wins over the wildcard), and the gate scope — static is
 * PUBLIC by design, `/api` stays gated.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "bun:test";
import type { Hono } from "hono";
import type { ServerDeps } from "../app";
import { buildApp } from "../app";
import {
	CACHE_IMMUTABLE,
	CACHE_REVALIDATE,
	MISSING_BUILD_REMEDY,
} from "../routes/static";
import { memorySessionStore } from "./memory-session-store";
import { stubRuntime } from "./streamless-runtime";

const TOKEN = "test-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };
const INDEX_HTML = "<!doctype html>\n<html>AgentBI SPA shell</html>";

const dirs: string[] = [];

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

interface AppFixtures {
	reportsDir: string;
	plotsDir: string;
	staticBuildDir?: string;
}

function appWith(fixtures: AppFixtures): Hono {
	return buildApp({
		runtime: stubRuntime,
		sessions: memorySessionStore(),
		readThreadMessages: async () => [],
		reportsDir: fixtures.reportsDir,
		plotsDir: fixtures.plotsDir,
		token: TOKEN,
		titleModel: { invoke: async () => ({}) },
		staticBuildDir: fixtures.staticBuildDir,
	} satisfies ServerDeps);
}

/**
 * A realistic SvelteKit adapter-static layout — the shell, a hashed immutable
 * asset, and the version json the build emits. The traversal canary sits at
 * the PARENT of the build dir (the temp root): a containment refusals deleted
 * would resolve a `..` pitch ONE level UP — a canary inside the dir would 404
 * every vector anyway (green-while-broken).
 */
interface BuildFixture {
	root: string;
	buildDir: string;
}

function writeBuild(): BuildFixture {
	const root = tempDir("srv-spa-");
	const buildDir = join(root, "build");
	mkdirSync(join(buildDir, "_app", "immutable"), { recursive: true });
	writeFileSync(join(buildDir, "index.html"), INDEX_HTML);
	writeFileSync(join(buildDir, "_app", "immutable", "entry.9f2c1d40.js"), "export const x = 1;\n");
	writeFileSync(join(buildDir, "_app", "version.json"), JSON.stringify({ version: "1" }));
	writeFileSync(join(buildDir, "favicon.ico"), "ico-bytes");
	writeFileSync(join(buildDir, "app.4b8f.css"), "body{}\n");
	mkdirSync(join(buildDir, "downloads"), { recursive: true });
	writeFileSync(join(buildDir, "downloads", "export.9c01.xlsx"), "xlsx-bytes"); // an UNMAPPED extension
	writeFileSync(join(root, "secret.txt"), "TOP SECRET"); // the canary, OUTSIDE the build dir
	return { root, buildDir };
}

/**
 * The phase-3 NIT's fixture: the build dir nested under a parent directory
 * LITERALLY named `immutable`. The cache decision reads the path RELATIVE to
 * the build dir, so that ancestor segment must not leak the 1y header on to
 * the shell — only genuine `_app/immutable/` output keeps it.
 */
function writeBuildUnderImmutableParent(): BuildFixture {
	const root = tempDir("srv-imm-");
	const buildDir = join(root, "immutable", "build");
	mkdirSync(join(buildDir, "_app", "immutable"), { recursive: true });
	writeFileSync(join(buildDir, "index.html"), INDEX_HTML);
	writeFileSync(join(buildDir, "_app", "immutable", "entry.9f2c1d40.js"), "export const x = 1;\n");
	return { root, buildDir };
}

/** Reports fixture only as far as the precedence pin needs: one real report behind a concrete `/api` route. */
function writeReports(): string {
	const root = tempDir("srv-rep-");
	const reportsDir = join(root, "reports");
	mkdirSync(reportsDir, { recursive: true });
	writeFileSync(join(reportsDir, "ejecutivo-ventas-20250101T000000Z.md"), "# Reporte\n");
	return reportsDir;
}

function baseFixtures(overrides: Partial<AppFixtures> = {}): AppFixtures {
	return { reportsDir: join(tmpdir(), "agentbi-no-reports"), plotsDir: join(tmpdir(), "agentbi-no-plots"), ...overrides };
}

describe("the static routes against a real temp build dir", () => {
	let fixtures: AppFixtures;

	afterEach(() => {
		while (dirs.length > 0) {
			rmSync(dirs.pop() as string, { recursive: true, force: true });
		}
	});

	test("assets serve the EXPLICIT MIME types and nosniff — never a sniffed type", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		for (const [requestPath, expectedType] of [
			["/_app/immutable/entry.9f2c1d40.js", "text/javascript; charset=utf-8"],
			["/app.4b8f.css", "text/css; charset=utf-8"],
			["/_app/version.json", "application/json"],
			["/favicon.ico", "image/x-icon"],
		] as [string, string][]) {
			const res = await app.request(requestPath);
			expect(`${requestPath} → ${res.status}`).toBe(`${requestPath} → 200`);
			// The header must BE the pinned table value, not Bun's sniffer beside it.
			expect(`${requestPath} → ${res.headers.get("content-type")}`).toBe(`${requestPath} → ${expectedType}`);
			expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		}
		const js = await app.request("/_app/immutable/entry.9f2c1d40.js");
		expect(await js.text()).toContain("export const x = 1;");
	});

	test("the cache split: /immutable/ is 1y immutable, everything else must-revalidate", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		expect((await app.request("/_app/immutable/entry.9f2c1d40.js")).headers.get("cache-control")).toBe(
			CACHE_IMMUTABLE,
		);
		// index.html, version.json (non-hashed) and root favicon revalidate — a
		// fresh build is visible on the next reload.
		for (const path of ["/", "/_app/version.json", "/favicon.ico"]) {
			const res = await app.request(path);
			expect(`${path} → ${res.headers.get("cache-control")}`).toBe(`${path} → ${CACHE_REVALIDATE}`);
			expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		}
	});

	test("an `immutable` segment OUTSIDE the build dir does not leak the immutable cache on to the shell", async () => {
		// The build dir itself sits under a parent LITERALLY named `immutable`:
		// the decision reads the path RELATIVE to the build dir, so only the
		// output's own `_app/immutable/` chain can be the hashed bundle.
		const build = writeBuildUnderImmutableParent();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		const shell = await app.request("/");
		expect(shell.status).toBe(200);
		expect(await shell.text()).toBe(INDEX_HTML);
		expect(shell.headers.get("cache-control")).toBe(CACHE_REVALIDATE);
		const asset = await app.request("/_app/immutable/entry.9f2c1d40.js");
		expect(asset.status).toBe(200);
		expect(asset.headers.get("cache-control")).toBe(CACHE_IMMUTABLE);
	});

	test("path-shaped GETs fall back to index.html — SPA routes and reloads", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		for (const path of ["/", "/a/deep/nested/route", "/wedge%20name"]) {
			const res = await app.request(path);
			expect(`${path} → ${res.status}`).toBe(`${path} → 200`);
			expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
			expect(res.headers.get("cache-control")).toBe(CACHE_REVALIDATE);
			expect(await res.text()).toBe(INDEX_HTML);
		}
	});

	test("MISSING build dir: every static GET answers the remedy JSON 404 naming `bun run build`", async () => {
		// A never-built path under a real temp root: the fresh-clone/dev state.
		const buildDir = join(tempDir("srv-none-"), "build");
		fixtures = baseFixtures({ staticBuildDir: buildDir });
		const app = appWith(fixtures);
		for (const path of ["/", "/_app/immutable/entry.9f2c1d40.js", "/favicon.ico", "/reports/x", "/reports/x.md"]) {
			const res = await app.request(path);
			const body = (await res.json()) as { error?: string };
			expect(`${path} → ${res.status}`).toBe(`${path} → 404`);
			expect(body.error).toBe(MISSING_BUILD_REMEDY);
		}
	});

	test("dir present, index missing (interrupted shell): path-shaped GETs answer the SAME remedy, assets still serve", async () => {
		const root = tempDir("srv-partial-");
		const buildDir = join(root, "build");
		mkdirSync(join(buildDir, "_app", "immutable"), { recursive: true });
		writeFileSync(join(buildDir, "_app", "immutable", "entry.9f2c1d40.js"), "export const x = 1;\n");
		writeFileSync(join(root, "secret.txt"), "TOP SECRET");
		fixtures = baseFixtures({ staticBuildDir: buildDir });
		const app = appWith(fixtures);
		for (const path of ["/", "/reports/x", "/reports/x.md", "/weird-no-extension"]) {
			const res = await app.request(path);
			const body = (await res.json()) as { error?: string };
			expect(`${path} → ${res.status}`).toBe(`${path} → 404`);
			expect(body.error).toBe(MISSING_BUILD_REMEDY);
		}
		// The asset half is unaffected: honest enough to serve what exists.
		const asset = await app.request("/_app/immutable/entry.9f2c1d40.js");
		expect(asset.status).toBe(200);
		expect(asset.headers.get("cache-control")).toBe(CACHE_IMMUTABLE);
	});

	test("a stale/missing asset extension is 404 JSON — never the HTML fallback", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		for (const path of [
			"/_app/immutable/old.b7d9e2c1.js", // stale hashed chunk
			"/missing.css",
		]) {
			const res = await app.request(path);
			const body = (await res.json()) as { error?: string };
			expect(`${path} → ${res.status}`).toBe(`${path} → 404`);
			// The honest 404 is the files.ts dialect, never the remedy itself.
			expect(body.error?.startsWith("No file '")).toBe(true);
		}
		// The present version.json still serves as application/json.
		const present = await app.request("/_app/version.json");
		expect(present.status).toBe(200);
		expect(present.headers.get("content-type")).toBe("application/json");
	});

	test("an unmapped extension still LOCKS: present → application/octet-stream, absent → JSON 404", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		// Present: the card's octet-stream fallback MIME, never the HTML shell.
		const present = await app.request("/downloads/export.9c01.xlsx");
		expect(present.status).toBe(200);
		expect(present.headers.get("content-type")).toBe("application/octet-stream");
		// Absent: the extension lock holds for unmapped extensions too — the
		// honest 404, not the fallback masking a stale artifact with HTML.
		const stale = await app.request("/downloads/old.export.0000.xlsx");
		const body = (await stale.json()) as { error?: string };
		expect(stale.status).toBe(404);
		expect(body.error?.startsWith("No file '")).toBe(true);
	});

	test("the /reports subtree is the SPA shell BEFORE the extension lock — deep links with .md land the app", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		for (const path of [
			"/reports/ejecutivo-ventas-20250101T000000Z.md", // the real deep-link shape: name includes .md
			"/reports/reporte%20con%20espacios.md", // an encoded name too — the client route owns node /reports/[name]
			"/reports", // the subtree root
		]) {
			const res = await app.request(path);
			expect(`${path} → ${res.status}`).toBe(`${path} → 200`);
			expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
			expect(res.headers.get("cache-control")).toBe(CACHE_REVALIDATE);
			expect(await res.text()).toBe(INDEX_HTML);
		}
		// The extension lock OUTSIDE the subtree still holds — the stale hashed
		// chunk stays the honest JSON 404, never the shell masking it.
		const stale = await app.request("/_app/immutable/stale.b7d9e2c1.js");
		expect(stale.status).toBe(404);
		const body = (await stale.json()) as { error?: string };
		expect(body.error?.startsWith("No file '")).toBe(true);
		expect(body.error !== MISSING_BUILD_REMEDY).toBe(true);
		// The `/api` decline is unaffected: the report asset stays behind the
		// bearer gate (the file is ONLY ever served there) and unmatched paths
		// keep the files.ts dialect.
		expect((await app.request("/api/reports/ejecutivo-ventas-20250101T000000Z.md")).status).toBe(401);
		const declined = await app.request("/api/unknown", { headers: AUTH });
		expect(declined.status).toBe(404);
		expect(((await declined.json()) as { error: string }).error).toBe("No file '/api/unknown'.");
	});

	test("the traversal matrix: .., percent-encoded, deep, null byte, absolute — 404-before-read, canary never touched", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		const canary = join(build.root, "secret.txt");
		for (const path of [
			"/..%2Fsecret.txt", // one up — lands ON the canary
			"/..%2F..%2Fsecret.txt", // deep up
			"/%2e%2e%2fsecret.txt", // the dot-encoding yawning
			"/..%2F..%2F..%2Fetc%2Fpasswd", // far traversal
			"/%2Fetc%2Fhosts", // absolute-shaped (URL-encoded)
			"/_app/immutable/..%2F..%2F..%2Fsecret.txt", // up from the nested tree
			"/%00.x", // null byte, poisoned segment
			"/secret%00.txt", // null byte inside a real name
		]) {
			const res = await app.request(path);
			const body = await res.text();
			expect(`${path} → ${res.status}`).toBe(`${path} → 404`);
			const message = `${path} leaked the canary: ${body}`;
			expect(body.includes("TOP SECRET"), message).toBe(false);
		}
		// A regressed handler might READ without serving correctly; the canary
		// still being on disk after every vector is the second half of the pin.
		expect(existsSync(canary)).toBe(true);
	});

	test("the /api DECLINE, build PRESENT: a tokened GET /api/unknown is an honest JSON 404 — never index.html, never the remedy", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		const res = await app.request("/api/unknown", { headers: AUTH });
		expect(res.status).toBe(404);
		expect(res.headers.get("content-type")).toContain("application/json");
		const body = (await res.json()) as { error?: string };
		expect(body.error).toBe("No file '/api/unknown'.");
		expect(body.error !== MISSING_BUILD_REMEDY).toBe(true);
		expect(body.error !== INDEX_HTML).toBe(true);
		// Bare (no token): the gate answers its own 401 first — unchanged.
		expect((await app.request("/api/unknown")).status).toBe(401);
	});

	test("the /api DECLINE, build MISSING: same honest 404, and NEVER the frontend remedy", async () => {
		const buildDir = join(tempDir("srv-none-"), "build");
		fixtures = baseFixtures({ staticBuildDir: buildDir });
		const app = appWith(fixtures);
		const res = await app.request("/api/unknown", { headers: AUTH });
		const body = (await res.json()) as { error?: string };
		expect(res.status).toBe(404);
		expect(body.error).toBe("No file '/api/unknown'.");
		expect(body.error !== MISSING_BUILD_REMEDY).toBe(true);
	});

	test("router precedence: the concrete /api route still wins AFTER the static wildcard registers", async () => {
		const build = writeBuild();
		const reportsDir = writeReports();
		fixtures = baseFixtures({ reportsDir, staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		const res = await app.request("/api/reports", { headers: AUTH });
		expect(res.status).toBe(200);
		const reports = (await res.json()) as { name: string }[];
		expect(reports.map((report) => report.name)).toEqual(["ejecutivo-ventas-20250101T000000Z.md"]);
	});

	test("gate scope: a static asset is 200 WITHOUT the token, /api stays 401 without it", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		const asset = await app.request("/index.html"); // no Authorization header
		expect(asset.status).toBe(200);
		expect(await asset.text()).toBe(INDEX_HTML);
		const spaRoute = await app.request("/reports/x");
		expect(spaRoute.status).toBe(200);
		// The same state at the API: the bearer gate holds exactly where it always was.
		expect((await app.request("/api/sessions")).status).toBe(401);
	});

	test("non-GET on non-/api keeps hono's default bare 404 — the group registers GET-only", async () => {
		const build = writeBuild();
		fixtures = baseFixtures({ staticBuildDir: build.buildDir });
		const app = appWith(fixtures);
		const res = await app.request("/", { method: "POST" });
		expect(res.status).toBe(404);
		// Hono's default body, NOT our JSON dialect and NOT the remedy.
		expect((await res.text())).toBe("404 Not Found");
		const postAsset = await app.request("/index.html", { method: "POST" });
		expect(postAsset.status).toBe(404);
	});

	test("optional dep: an API-only composition (staticBuildDir absent) changes nothing on the API surface", async () => {
		fixtures = baseFixtures();
		const app = appWith(fixtures);
		const res = await app.request("/_app/immutable/entry.9f2c1d40.js");
		// No wildcard route exists at all: hono's default text 404, not our dialect.
		expect(res.status).toBe(404);
		expect(res.headers.get("content-type")).not.toContain("application/json");
		expect((await res.json().catch(() => null))).toBeNull();
		expect((await app.request("/api/sessions", { headers: AUTH })).status).toBe(200);
	});
});
