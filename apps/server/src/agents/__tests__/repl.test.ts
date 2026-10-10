/**
 * The REPL, with fake IO and a fake runtime: the loop's entire decision surface
 * is exit codes and channel routing, and every claim here is observable without
 * a process, a key, or an LLM. `main.ts` stays untestable (gate G2) — the real
 * IO binding (`stdio.ts`) is exercised only by the documented manual smoke.
 */

import { describe, expect, test } from "bun:test";
import { type AgentRuntime } from "../agent-runtime";
import { oneShotQuestion, runRepl, type ReplIo } from "../repl";
import { ToolSurfaceError } from "../tools";
interface FakeIo {
	io: ReplIo;
	stdout: string[];
	stderr: string[];
}

/** Async-iterable input lines, captured channels — the injected IO a test owns. */
function fakeIo(lines: string[]): FakeIo {
	const stdout: string[] = [];
	const stderr: string[] = [];
	const io: ReplIo = {
		read: (async function* () {
			for (const line of lines) {
				yield line;
			}
		})(),
		write: (line: string) => {
			stdout.push(line);
		},
		error: (line: string) => {
			stderr.push(line);
		},
	};
	return { io, stdout, stderr };
}

interface FakeRuntime extends AgentRuntime {
	asks: { prompt: string; threadId: string | undefined }[];
}

/** A runtime that answers deterministically and records what the loop asked. */
function fakeRuntime(options: {
	ask?: (prompt: string) => string;
	listKpis?: (domainId?: string) => string;
	kpisFail?: ToolSurfaceError;
} = {}): FakeRuntime {
	const asks: { prompt: string; threadId: string | undefined }[] = [];
	const runtime: AgentRuntime = {
		ask: async (prompt: string, threadId?: string) => {
			asks.push({ prompt, threadId });
			return options.ask === undefined ? `answer:${prompt}` : options.ask(prompt);
		},
		listDomains: async () => [
			{ id: "comercial", name: "Comercial", kpis: 2 },
			{ id: "logistica", name: "Logística", kpis: 0 },
		],
		listKpis: async (domainId?: string) => {
			if (options.kpisFail !== undefined && domainId === "nope") {
				throw options.kpisFail;
			}
			return options.listKpis === undefined
				? domainId === undefined
					? "all: a — A; b — B"
					: `${domainId}: a — A`
				: options.listKpis(domainId);
		},
	};
	return { ...runtime, asks } as FakeRuntime;
}

describe("runRepl — the interactive loop", () => {
	test("/exit ends the session immediately with code 0", async () => {
		const runtime = fakeRuntime();
		const { io, stdout } = fakeIo(["/exit"]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
		// Banner only; nothing asked.
		expect(stdout).toEqual(["AgentBI. Ask a question; /exit to quit; /domains; /kpis <domain-id>"]);
		expect(runtime.asks).toHaveLength(0);
	});

	test("EOF (Ctrl-D) is the same exit path: code 0", async () => {
		const runtime = fakeRuntime();
		const { io } = fakeIo([]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
	});

	test("an empty line re-prompts: nothing asked, the loop continues", async () => {
		const runtime = fakeRuntime();
		const { io } = fakeIo(["", "  ", "hello"]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
		// Whitespace is skipped, then "hello" reaches the runtime, trimmed.
		expect(runtime.asks).toHaveLength(1);
		expect(runtime.asks[0]?.prompt).toBe("hello");
	});

	test("a question answers to stdout and keeps looping; the thread id carries across turns", async () => {
		const runtime = fakeRuntime();
		const { io, stdout } = fakeIo(["how many orders?", "and now?", "/exit"]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
		expect(stdout).toEqual([
			"AgentBI. Ask a question; /exit to quit; /domains; /kpis <domain-id>",
			"answer:how many orders?",
			"answer:and now?",
		]);
		// AC: one threadId per session — checkpointer continuity between turns.
		expect(runtime.asks).toHaveLength(2);
		expect(runtime.asks[0]?.threadId).toBe(runtime.asks[1]?.threadId);
		expect(runtime.asks[0]?.threadId).toContain("repl-");
	});

	test("/domains renders the catalog line without touching the LLM", async () => {
		const runtime = fakeRuntime();
		const { io, stdout } = fakeIo(["/domains", "/exit"]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
		expect(stdout).toContain("comercial · Comercial · 2 KPI(s)\nlogistica · Logística · 0 KPI(s)");
		expect(runtime.asks).toHaveLength(0);
	});

	/** The try/catch deviation's /domains half: a rejected catalog is repairable and the loop survives. */
	test("/domains over a rejected catalog writes the repairable message to stderr and keeps looping", async () => {
		const runtime = {
			...fakeRuntime(),
			listDomains: async () => {
				throw new ToolSurfaceError("The metric layer at '/x' could not be read; ... Cause: raw error text");
			},
		} as unknown as FakeRuntime;
		const { io, stdout, stderr } = fakeIo(["/domains", "how many orders?", "/exit"]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
		expect(stderr).toEqual(["The metric layer at '/x' could not be read; ... Cause: raw error text"]);
		expect(stdout.join("\n")).not.toContain("could not be read");
		// The loop went on and answered the next question.
		expect(runtime.asks).toHaveLength(1);
		expect(runtime.asks[0]?.prompt).toBe("how many orders?");
	});

	test("/kpis <id> renders the digest without touching the LLM", async () => {
		const runtime = fakeRuntime();
		const { io, stdout } = fakeIo(["/kpis comercial", "/exit"]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
		expect(stdout).toContain("comercial: a — A");
		expect(runtime.asks).toHaveLength(0);
	});

	test("a bare /kpis digests the whole layer", async () => {
		const runtime = fakeRuntime();
		const { io, stdout } = fakeIo(["/kpis", "/exit"]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
		expect(stdout).toContain("all: a — A; b — B");
	});

	/** A failure is repairable and the loop keeps going: the fix is on stderr. */
	test("/kpis over an unknown domain writes the repairable message to stderr and keeps looping", async () => {
		const runtime = fakeRuntime({
			kpisFail: new ToolSurfaceError("No domain 'nope'. Available domains: comercial, logistica."),
		});
		const { io, stdout, stderr } = fakeIo(["/kpis nope", "how many orders?", "/exit"]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
		// stdout stayed clean; stderr carries the repairable row...
		expect(stdout.join("\n")).not.toContain("No domain");
		expect(stderr).toEqual(["No domain 'nope'. Available domains: comercial, logistica."]);
		// ...and the loop went on to answer the following question.
		expect(runtime.asks).toHaveLength(1);
		expect(runtime.asks[0]?.prompt).toBe("how many orders?");
	});

	test("an ask failure writes the repairable message to stderr and keeps looping", async () => {
		const runtime = fakeRuntime({
			ask: (prompt) => {
				if (prompt === "break") {
					throw new ToolSurfaceError("OPENCODE_API_KEY is not set: provider credentials live in .env, never in conf.yaml.");
				}
				return "fine";
			},
		});
		const { io, stderr, stdout } = fakeIo(["break", "again", "/exit"]);
		const code = await runRepl(runtime, io);
		expect(code).toBe(0);
		expect(stderr).toEqual(["OPENCODE_API_KEY is not set: provider credentials live in .env, never in conf.yaml."]);
		// The loop continued past the failure and answered the next question.
		expect(stdout).toContain("fine");
		expect(runtime.asks).toHaveLength(2);
	});
});

describe("runRepl — the one-shot (--ask)", () => {
	test("one-shot success: the answer on stdout, exit 0, and nothing else was written", async () => {
		const runtime = fakeRuntime();
		const { io, stdout, stderr } = fakeIo(["never read"]);
		const code = await runRepl(runtime, io, { oneShot: "how many orders?" });

		expect(code).toBe(0);
		// stdout carries ONLY the answer — no banner, no progress channel
		// (its absence is the v7 contract), no echo of the input.
		expect(stdout).toEqual(["answer:how many orders?"]);
		expect(stderr).toEqual([]);
		expect(runtime.asks).toHaveLength(1);
		expect(runtime.asks[0]?.prompt).toBe("how many orders?");
	});

	test("one-shot failure: exit 1 and the repairable message on stderr", async () => {
		const runtime = fakeRuntime({
			ask: () => {
				throw new ToolSurfaceError("OPENCODE_API_KEY is not set: provider credentials live in .env, never in conf.yaml.");
			},
		});
		const { io, stdout, stderr } = fakeIo(["never read"]);
		const code = await runRepl(runtime, io, { oneShot: "how many orders?" });

		expect(code).toBe(1);
		expect(stdout).toEqual([]);
		expect(stderr).toEqual(["OPENCODE_API_KEY is not set: provider credentials live in .env, never in conf.yaml."]);
	});

	test("one-shot stdout purity holds even when the answer is empty or multiline", async () => {
		const runtime = fakeRuntime({ ask: () => "line one\nline two" });
		const { io, stdout, stderr } = fakeIo([]);
		const code = await runRepl(runtime, io, { oneShot: "m" });
		expect(code).toBe(0);
		expect(stdout).toEqual(["line one\nline two"]);
		expect(stderr).toEqual([]);
	});
});

describe("oneShotQuestion — the argv contract", () => {
	test("--ask followed by the quoted question yields the question", () => {
		expect(oneShotQuestion(["bun", "run", "src/main.ts", "--ask", "how many orders?"])).toBe("how many orders?");
	});

	test("no --ask yields undefined (the interactive loop)", () => {
		expect(oneShotQuestion(["bun", "run", "src/main.ts"])).toBeUndefined();
	});

	test("a bare --ask with no question yields undefined, not an empty string", () => {
		expect(oneShotQuestion(["bun", "run", "src/main.ts", "--ask"])).toBeUndefined();
	});
});
