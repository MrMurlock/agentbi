/**
 * The session/message REST surface over `buildApp`'s fetch handler — offline,
 * real hono, fake store and fake runtime.
 *
 * The store is the in-memory stub of `memory-session-store.ts`; the runtime
 * stub is a stream-less `RunEventSource` the run route never touches here; the
 * read-back is a spy that answers the honest `{role, content, …}` shape —
 * root-level tool activity included (ai `toolCalls`, `role: "tool"` entries).
 * The
 * bearer gate is exercised at the two failure pitches the story names
 * (missing header, wrong token) plus the happy path behind it.
 */

import { describe, expect, test } from "bun:test";
import type { Hono } from "hono";
import type { ThreadMessage } from "../../persistence/thread-peek";
import type { ServerDeps } from "../app";
import { buildApp } from "../app";
import { memorySessionStore } from "./memory-session-store";
import { stubRuntime } from "./streamless-runtime";

const TOKEN = "test-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };

/** The sessions suites need no streaming; a stream-less source still builds the app honestly. */
const streamlessRuntime = stubRuntime;

function makeApp(readThreadMessages: ThreadMessage[] = [], readCalls?: string[]): Hono {
	return buildApp({
		runtime: streamlessRuntime,
		sessions: memorySessionStore(),
		readThreadMessages: async (threadId) => {
			readCalls?.push(threadId);
			return readThreadMessages;
		},
		reportsDir: "/tmp/agentbi-no-reports",
		plotsDir: "/tmp/agentbi-no-plots",
		token: TOKEN,
		titleModel: { invoke: async () => ({}) },
	} satisfies ServerDeps);
}

describe("the session/message REST surface", () => {
	test("401 without an Authorization header, 401 with a wrong token", async () => {
		const app = makeApp();
		const body = { id: "s1" };
		const bare = await app.request("/api/sessions", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		expect(bare.status).toBe(401);
		const wrong = await app.request("/api/sessions", {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer not-${TOKEN}` },
			body: JSON.stringify(body),
		});
		expect(wrong.status).toBe(401);
	});

	test("the full happy path: create, list, get, messages", async () => {
		const readCalls: string[] = [];
		const app = makeApp(
			[
				{ role: "user", content: "pregunta" },
				{ role: "ai", content: "respuesta" },
			],
			readCalls,
		);

		const created = await app.request("/api/sessions", {
			method: "POST",
			headers: { "content-type": "application/json", ...AUTH },
			body: JSON.stringify({ id: "thread-1" }),
		});
		expect(created.status).toBe(201);
		const row = (await created.json()) as {
			id: string;
			title: string | null;
			lastMessage: string | null;
			createdAt: string;
			updatedAt: string;
		};
		// The row shape card 3 returns: empty title and message, timestamps present.
		expect(row.id).toBe("thread-1");
		expect(row.title).toBe(null);
		expect(row.lastMessage).toBe(null);
		expect(new Date(row.createdAt).getTime()).not.toBeNaN();
		expect(new Date(row.updatedAt).getTime()).not.toBeNaN();

		const listed = (await (await app.request("/api/sessions", { headers: AUTH })).json()) as {
			id: string;
		}[];
		expect(listed).toHaveLength(1);
		expect(listed[0]?.id).toBe("thread-1");

		const got = await app.request("/api/sessions/thread-1", { headers: AUTH });
		expect(got.status).toBe(200);
		expect(((await got.json()) as { id: string }).id).toBe("thread-1");

		const messages = await app.request("/api/sessions/thread-1/messages", { headers: AUTH });
		expect(messages.status).toBe(200);
		const body = (await messages.json()) as unknown[];
		// The honest shape, exactly the one `readThreadMessages` returns.
		expect(body).toEqual([
			{ role: "user", content: "pregunta" },
			{ role: "ai", content: "respuesta" },
		]);
		expect(readCalls).toEqual(["thread-1"]);
	});

	test("the messages route serves the extended shape verbatim: ai toolCalls and tool results ride through unchanged", async () => {
		// The spy's answer IS the read-back contract; this pins that the route
		// does not strip or reshape the tool-activity fields the frontend
		// rebuilds old threads from.
		const activity = [
			{ role: "user", content: "pregunta" },
			{
				role: "ai",
				content: "",
				toolCalls: [{ id: "call-1", name: "get_kpi", args: { kpiId: "money_moved" } }],
			},
			{
				role: "tool",
				toolCallId: "call-1",
				toolName: "get_kpi",
				status: "error" as const,
				content: "no disponible",
			},
			{ role: "ai", content: "respuesta" },
		];
		const app = makeApp(activity as ThreadMessage[]);
		const created = await app.request("/api/sessions", {
			method: "POST",
			headers: { "content-type": "application/json", ...AUTH },
			body: JSON.stringify({ id: "thread-1" }),
		});
		expect(created.status).toBe(201);
		const messages = await app.request("/api/sessions/thread-1/messages", { headers: AUTH });
		expect(messages.status).toBe(200);
		expect((await messages.json()) as unknown).toEqual(activity);
	});

	test("409 on a duplicate id (SessionExistsError → 409)", async () => {
		const app = makeApp();
		const create = (): Response | Promise<Response> =>
			app.request("/api/sessions", {
				method: "POST",
				headers: { "content-type": "application/json", ...AUTH },
				body: JSON.stringify({ id: "dupe" }),
			});
		expect((await create()).status).toBe(201);
		const second = await create();
		expect(second.status).toBe(409);
		expect(((await second.json()) as { error: string }).error).toContain("dupe");
	});

	test("404 on every per-id route for an unknown session", async () => {
		const readCalls: string[] = [];
		const app = makeApp(
			[
				{ role: "ai", content: "nope" },
			],
			readCalls,
		);
		const got = await app.request("/api/sessions/ghost", { headers: AUTH });
		expect(got.status).toBe(404);
		const messages = await app.request("/api/sessions/ghost/messages", { headers: AUTH });
		expect(messages.status).toBe(404);
		// The messages route must check the SESSION row first: an unknown session
		// never reaches the checkpointer read even when the thread exists there.
		expect(readCalls).toEqual([]);
	});

	test("the POST body schema is strict: missing id is 400, an extra key is 400", async () => {
		const app = makeApp();
		const post = (payload: unknown): Response | Promise<Response> =>
			app.request("/api/sessions", {
				method: "POST",
				headers: { "content-type": "application/json", ...AUTH },
				body: JSON.stringify(payload),
			});
		expect((await post({})).status).toBe(400);
		expect((await post({ id: "s", prompt: "x" })).status).toBe(400);
	});
});
