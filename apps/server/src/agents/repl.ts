/**
 * The user-facing entry point until a web UI exists: one interactive session
 * over injected IO, or one `--ask` question.
 *
 * **Why this is a separate, importable module:** gate G2 forbids tests from
 * reaching `main.ts`, so the loop lives here and is driveable with a fake
 * runtime and fake IO — the loop's decisions are exit codes and channel
 * routing, and both are observable without a process.
 *
 * **Channel split (v7 minimal form):** answers and command output go to
 * `write` (stdout); failures go to `error` (stderr). There is no third channel
 * — progress machinery does not exist since v7, and its absence is the
 * contract. In one-shot mode stdout carries the answer and nothing else: the
 * banner is skipped, and an answer or a repairable message is the only line
 * the module writes at all.
 *
 * **One thread per session.** The `threadId` is generated once per `runRepl`
 * and handed to every `ask`, so checkpointer continuity spans the whole
 * session — each question continues the same conversation.
 *
 * No `process.exit` in here: the module returns the exit code (0 answered /
 * clean exit, 1 failed); `main.ts` is what turns it into a status.
 */

import type { AgentRuntime } from "./agent-runtime";
import { ToolSurfaceError } from "./tools";

/** The two channels the loop sees. `read` is an async iterable of input lines (readline in production). */
export interface ReplIo {
	read: AsyncIterable<string>;
	write(line: string): void;
	error(line: string): void;
}

/** `--ask "<question>"` or nothing: the one argv contract the entry point owns. */
export function oneShotQuestion(argv: string[]): string | undefined {
	const index = argv.indexOf("--ask");
	if (index === -1) {
		return undefined;
	}
	return argv[index + 1];
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

const BANNER = "AgentBI. Ask a question; /exit to quit; /domains; /kpis <domain-id>";

/**
 * Run one session. Returns the process exit code: 0 for a clean exit (EOF,
 * `/exit`, or an answered one-shot), 1 for a failed one-shot. Interactive
 * failures write the repairable message to `error` and keep looping.
 */
export async function runRepl(runtime: AgentRuntime, io: ReplIo, mode: { oneShot?: string } = {}): Promise<number> {
	const threadId = `repl-${crypto.randomUUID()}`; // ONE thread per session → checkpointer continuity

	if (mode.oneShot !== undefined) {
		try {
			io.write(await runtime.ask(mode.oneShot, threadId));
			return 0;
		} catch (error) {
			io.error(errorMessage(error));
			return 1;
		}
	}

	io.write(BANNER);
	for await (const line of io.read) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		if (trimmed === "/exit") return 0; // Ctrl-D = EOF of io.read → the same exit path (0)
		if (trimmed === "/domains") {
			// Command output is a stdout answer like any other: no LLM is touched.
			try {
				const list = await runtime.listDomains();
				io.write(list.map((d) => `${d.id} · ${d.name} · ${d.kpis} KPI(s)`).join("\n"));
			} catch (error) {
				io.error(errorMessage(error));
			}
			continue;
		}
		if (trimmed.startsWith("/kpis")) {
			// A bare `/kpis` digests the whole layer; a named one scopes. A broken
			// domain id is a REPAIRABLE failure: message to stderr, loop keeps going.
			const domainId = trimmed.slice(5).trim();
			try {
				io.write(await runtime.listKpis(domainId === "" ? undefined : domainId));
			} catch (error) {
				io.error(errorMessage(error));
			}
			continue;
		}
		try {
			io.write(await runtime.ask(trimmed, threadId));
		} catch (error) {
			// stderr keeps the failure out of the piped-answer path; every
			// ask-failure is repairable by design.
			io.error(errorMessage(error));
		}
	}
	return 0;
}
