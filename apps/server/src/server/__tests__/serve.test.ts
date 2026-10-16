/**
 * The bootstrap decisions, offline: the entry mode, the token guard, the port
 * reader — everything `main.ts` composes from, in one testable place (G2 keeps
 * `main.ts` itself unreachable) — plus one REAL serve case: `startServer`
 * binds, Bun answers the bearer gate over the loopback socket, and a stopped
 * server stops.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { apiTokenFrom, entryMode, servePort, startServer } from "../serve";
import { buildApp, type ServerDeps } from "../app";
import { stubRuntime } from "./streamless-runtime";
import { memorySessionStore } from "./memory-session-store";

describe("entryMode — the one argv contract", () => {
	test("--cli → the REPL; --ask implies the cli (the one-shot inherited); default is the server", () => {
		expect(entryMode(["bun", "src/main.ts", "--cli"])).toBe("cli");
		expect(entryMode(["bun", "src/main.ts", "--ask", "¿Cuántos pedidos?"])).toBe("cli");
		// The DEFAULT: no flag, the server serves.
		expect(entryMode(["bun", "src/main.ts"])).toBe("server");
		// The generation flags are not the entry decision.
		expect(entryMode(["bun", "src/main.ts", "--force-kpi-gen"])).toBe("server");
	});

	test("--cli wins even when --ask is also present", () => {
		expect(entryMode(["bun", "src/main.ts", "--cli", "--ask", "q"])).toBe("cli");
	});
});

describe("apiTokenFrom — the fail-loud guard", () => {
	test("missing → throw naming AGENTBI_API_TOKEN", () => {
		expect(() => apiTokenFrom({})).toThrow("AGENTBI_API_TOKEN");
	});

	test("empty and whitespace count as not configured (the .example_env rule)", () => {
		expect(() => apiTokenFrom({ AGENTBI_API_TOKEN: "" })).toThrow("AGENTBI_API_TOKEN");
		expect(() => apiTokenFrom({ AGENTBI_API_TOKEN: "   " })).toThrow("AGENTBI_API_TOKEN");
	});

	test("a whitespace-padded token is trimmed (bearerAuth trims the presented credential too)", () => {
		expect(apiTokenFrom({ AGENTBI_API_TOKEN: "  secret-token-123  " })).toBe("secret-token-123");
	});

	test("a real token passes through untouched", () => {
		expect(apiTokenFrom({ AGENTBI_API_TOKEN: "secret-token-123" })).toBe("secret-token-123");
	});

	test("a token outside hono's bearer charset throws naming the key and the accepted charset", () => {
		// A space INSIDE the value (trim cannot explain it away) and an exotic
		// symbol: both would boot fine and then 401 every request forever.
		expect(() => apiTokenFrom({ AGENTBI_API_TOKEN: "abc def" })).toThrow(/AGENTBI_API_TOKEN/);
		expect(() => apiTokenFrom({ AGENTBI_API_TOKEN: "tok!en" })).toThrow(/bearerAuth/);
		// The padding character `=` is not part of the accepted class either.
		expect(() => apiTokenFrom({ AGENTBI_API_TOKEN: "abc=" })).toThrow(/AGENTBI_API_TOKEN/);
	});
});

describe("servePort — the env-parsed port", () => {
	test("unset or empty → 3000", () => {
		expect(servePort({})).toBe(3000);
		expect(servePort({ PORT: "" })).toBe(3000);
		expect(servePort({ PORT: "  " })).toBe(3000);
	});

	test("a numeric PORT is honored; whitespace around it is tolerated", () => {
		expect(servePort({ PORT: "8123" })).toBe(8123);
		expect(servePort({ PORT: " 8123 " })).toBe(8123);
	});

	test("a non-numeric, negative, or out-of-range PORT throws naming PORT; 0 means OS-assigned", () => {
		expect(() => servePort({ PORT: "banana" })).toThrow("PORT");
		expect(servePort({ PORT: "0" })).toBe(0);
		expect(() => servePort({ PORT: "-1" })).toThrow("PORT");
		expect(() => servePort({ PORT: "70000" })).toThrow("PORT");
		expect(() => servePort({ PORT: "1.5" })).toThrow("PORT");
	});
});

describe("startServer — one real serve case over the loopback", () => {
	test("Bun.serve binds, the bearer gate answers 401/404 over a REAL socket, and stop ends it", async () => {
		const deps: ServerDeps = {
			runtime: stubRuntime,
			sessions: memorySessionStore(),
			readThreadMessages: async () => [],
			reportsDir: "/tmp/agentbi-no-reports",
			plotsDir: "/tmp/agentbi-no-plots",
			token: "real-token",
			titleModel: { invoke: async () => ({}) },
		};
		const started = startServer(deps, { PORT: "0" });
		// A real fetch through the loopback: auth first — the gate is the same
		// middleware the app.request suites see, now with a socket behind it.
		try {
			expect(started.port).toBeGreaterThan(0);
			const bare = await fetch(`http://localhost:${started.port}/api/sessions`);
			expect(bare.status).toBe(401);
			const authed = await fetch(`http://localhost:${started.port}/api/sessions`, {
				method: "POST",
				headers: { "content-type": "application/json", authorization: "Bearer real-token" },
				body: JSON.stringify({ id: "socket-session" }),
			});
			expect(authed.status).toBe(201);
			const wrongAuth = await fetch(`http://localhost:${started.port}/api/sessions`, {
				headers: { authorization: "Bearer no" },
			});
			expect(wrongAuth.status).toBe(401);
		} finally {
			started.stop();
		}
		// After stop, the socket is closed: an attempt fails to connect.
		await expect(fetch(`http://localhost:${started.port}/api/sessions`)).rejects.toBeTruthy();
	});
});

describe("startServer — the missing-build narration (frontend-03, one stderr warn)", () => {
	/** Reuses serve.test's real-socket posture; the narration lines ride console.error (stderr). */
	function depsWith(staticBuildDir?: string): ServerDeps {
		return {
			runtime: stubRuntime,
			sessions: memorySessionStore(),
			readThreadMessages: async () => [],
			reportsDir: "/tmp/agentbi-no-reports",
			plotsDir: "/tmp/agentbi-no-plots",
			token: "real-token",
			titleModel: { invoke: async () => ({}) },
			staticBuildDir,
		};
	}

	/** Warn lines are narrated, not branched: exactly the calls naming the missing build. */
	function warnLines(spy: { mock: { calls: unknown[][] } }): string[] {
		return spy.mock.calls
			.flatMap((call) => call.map((line) => String(line)))
			.filter((line) => line.includes("frontend build"));
	}

	const dirs: string[] = [];

	afterEach(() => {
		while (dirs.length > 0) {
			rmSync(dirs.pop() as string, { recursive: true, force: true });
		}
	});

	test("a MISSING staticBuildDir warns ONCE on stderr naming `bun run build`, and STILL binds (dev flow keeps working)", () => {
		const spy = spyOn(console, "error");
		const missingDir = join(tmpdir(), "agentbi-never-built", "build"); // never created
		const started = startServer(depsWith(missingDir), { PORT: "0" });
		try {
			expect(started.port).toBeGreaterThan(0); // the boot NEVER failed
			const lines = warnLines(spy);
			expect(lines.length).toBe(1);
			expect(lines[0]).toContain("bun run build");
		} finally {
			started.stop();
			spy.mockRestore();
		}
	});

	test("an EMPTY staticBuildDir warns too; a populated one does not, and absent means no warn at all", () => {
		const root = mkdtempSync(join(tmpdir(), "srv-warn-"));
		dirs.push(root);
		const emptyDir = join(root, "build");
		mkdirSync(emptyDir, { recursive: true });
		const populatedDir = join(root, "real-build");
		mkdirSync(populatedDir, { recursive: true });
		writeFileSync(join(populatedDir, "index.html"), "<html>shell</html>");

		const emptySpy = spyOn(console, "error");
		const emptyStarted = startServer(depsWith(emptyDir), { PORT: "0" });
		try {
			expect(warnLines(emptySpy).length).toBe(1);
		} finally {
			emptyStarted.stop();
			emptySpy.mockRestore();
		}

		const populatedSpy = spyOn(console, "error");
		const populatedStarted = startServer(depsWith(populatedDir), { PORT: "0" });
		try {
			expect(warnLines(populatedSpy)).toEqual([]);
		} finally {
			populatedStarted.stop();
			populatedSpy.mockRestore();
		}

		const absentSpy = spyOn(console, "error");
		const absentStarted = startServer(depsWith(), { PORT: "0" });
		try {
			expect(warnLines(absentSpy)).toEqual([]);
		} finally {
			absentStarted.stop();
			absentSpy.mockRestore();
		}
	});
});

describe("buildApp — the composed app's own bug-catches", () => {
	test("an empty token refuses to build (auth policy stays composition's, but a bug is loud)", () => {
		const deps = {
			runtime: stubRuntime,
			sessions: memorySessionStore(),
			readThreadMessages: async () => [],
			reportsDir: "/tmp/x",
			plotsDir: "/tmp/y",
			token: "",
			titleModel: { invoke: async () => ({}) },
		} satisfies ServerDeps;
		expect(() => buildApp(deps)).toThrow("AGENTBI_API_TOKEN");
	});

	test("a runtime with no streamRun face refuses to build, naming the gap", () => {
		const deps = {
			runtime: {},
			sessions: memorySessionStore(),
			readThreadMessages: async () => [],
			reportsDir: "/tmp/x",
			plotsDir: "/tmp/y",
			token: "t",
			titleModel: { invoke: async () => ({}) },
		} satisfies ServerDeps;
		expect(() => buildApp(deps)).toThrow("streamRun");
	});
});
