/**
 * The slice-1 wrapper suite, over injected fake `fetchFn`s — no network, no
 * server imports (the client is tested against shapes copied with pointer
 * comments, never against the server's code). Pins the card's wrapper rows:
 * bearer attach from the `tokenSource` seam, the `{error}` body dialect as the
 * rejection message, the honest per-status fallbacks, and the card-pinned
 * 401 ordering — `onUnauthorized` fires BEFORE the plain rejection settles.
 */

import { describe, expect, test } from "bun:test";
import { createHttp, HttpFailure } from "./http.js";

/** A recorded call: what the wrapper actually asked the transport to do. */
interface RecordedCall {
	url: string;
	init: RequestInit;
}

/** One fake fetch: answers every call with the given status+body and records the request. */
function fakeFetch(status: number, body: string, calls: RecordedCall[] = []): typeof fetch {
	const impl = (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
		calls.push({ url: String(_url), init: init ?? {} });
		return Promise.resolve(new Response(body, { status }));
	};
	return impl as unknown as typeof fetch;
}

/** A fake fetch whose transport itself fails (server down, DNS, abort). */
function failingFetch(error: unknown): typeof fetch {
	const impl = (): Promise<Response> => Promise.reject(error);
	return impl as unknown as typeof fetch;
}

const TOKEN_SOURCE = (): string | null => "test-token-123";

describe("createHttp · the bearer attach", () => {
	test("attaches Authorization from the tokenSource, read per call", async () => {
		const calls: RecordedCall[] = [];
		let token: string | null = "first-token";
		const http = createHttp({
			fetchFn: fakeFetch(200, "{}", calls),
			tokenSource: () => token,
			onUnauthorized: () => {},
		});
		await http.request("sessions");
		token = "second-token";
		await http.request("sessions");
		expect(calls).toHaveLength(2);
		expect(calls[0]?.init.headers).toBeInstanceOf(Headers);
		expect((calls[0]?.init.headers as Headers).get("Authorization")).toBe("Bearer first-token");
		expect((calls[1]?.init.headers as Headers).get("Authorization")).toBe("Bearer second-token");
	});

	test("no token stored → no Authorization header; the request still goes out to meet the server's 401", async () => {
		const calls: RecordedCall[] = [];
		const http = createHttp({
			fetchFn: fakeFetch(401, JSON.stringify({ error: "Unauthorized" }), calls),
			tokenSource: (): string | null => null,
			onUnauthorized: () => {},
		});
		await expect(http.request("sessions")).rejects.toThrow("Unauthorized");
		expect((calls[0]?.init.headers as Headers).get("Authorization")).toBeNull();
	});

	test("joins baseUrl with the path; init headers survive the merge", async () => {
		const calls: RecordedCall[] = [];
		const http = createHttp({
			fetchFn: fakeFetch(200, "{}", calls),
			tokenSource: TOKEN_SOURCE,
			onUnauthorized: () => {},
			baseUrl: "/api",
		});
		await http.request("reports", { headers: { "Content-Type": "application/json" }, method: "POST" });
		expect(calls[0]?.url).toBe("/api/reports");
		expect(calls[0]?.init.method).toBe("POST");
		expect((calls[0]?.init.headers as Headers).get("Content-Type")).toBe("application/json");
	});
});

describe("createHttp · ok responses resolve untouched", () => {
	test("the ok Response is what the caller reads", async () => {
		const http = createHttp({
			fetchFn: fakeFetch(200, '<svg id="one"/>'),
			tokenSource: TOKEN_SOURCE,
			onUnauthorized: () => {},
		});
		const response = await http.request("plots/x.svg");
		expect(response.ok).toBe(true);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe('<svg id="one"/>');
	});
});

describe("createHttp · the {error} dialect and honest status lines", () => {
	test("401: onUnauthorized fires BEFORE the rejection settles, with the server's message", async () => {
		const order: string[] = [];
		const http = createHttp({
			fetchFn: fakeFetch(401, JSON.stringify({ error: "Unauthorized" })),
			tokenSource: TOKEN_SOURCE,
			onUnauthorized: () => order.push("callback"),
		});
		const rejection = http.request("sessions").catch(() => order.push("rejection"));
		await rejection;
		// The pinned order — the hook claims the failure before any catch can observe it.
		expect(order).toEqual(["callback", "rejection"]);
	});

	test("401 with a body outside the dialect: hook still fires; fallback status line", async () => {
		const calls: string[] = [];
		const http = createHttp({
			fetchFn: fakeFetch(401, "<html>proxy page</html>"),
			tokenSource: TOKEN_SOURCE,
			onUnauthorized: () => calls.push("callback"),
		});
		await expect(http.request("sessions")).rejects.toThrow("Token inválido o ausente (401).");
		expect(calls).toEqual(["callback"]);
	});

	test("404 and 409: the server's own message travels verbatim; no hook involved", async () => {
		let unauthorizedCalls = 0;
		const impl = (_url: string | URL | Request, init: RequestInit): Promise<Response> => {
			const method = (init.method ?? "GET") as string;
			const status = method === "POST" ? 409 : 404;
			const message = method === "POST" ? "Session 'a' already exists." : "No file 'x.md'.";
			return Promise.resolve(new Response(JSON.stringify({ error: message }), { status }));
		};
		const http = createHttp({
			fetchFn: impl as unknown as typeof fetch,
			tokenSource: TOKEN_SOURCE,
			onUnauthorized: () => {
				unauthorizedCalls += 1;
			},
		});
		await expect(http.request("sessions/a/messages")).rejects.toThrow("No file 'x.md'.");
		await expect(http.request("sessions", { method: "POST" })).rejects.toThrow("Session 'a' already exists.");
		expect(unauthorizedCalls).toBe(0);
	});

	test("5xx: the honest transport line names the status", async () => {
		const http = createHttp({
			fetchFn: fakeFetch(503, "boom"),
			tokenSource: TOKEN_SOURCE,
			onUnauthorized: () => {},
		});
		await expect(http.request("sessions")).rejects.toThrow("Error del servidor (503).");
	});

	test("unknown status: honest fallback line", async () => {
		const http = createHttp({
			fetchFn: fakeFetch(418, "{}"),
			tokenSource: TOKEN_SOURCE,
			onUnauthorized: () => {},
		});
		await expect(http.request("sessions")).rejects.toThrow("Error HTTP 418.");
	});

	test("the rejection is a plain Error to consumers — message readable, class internal", async () => {
		const http = createHttp({
			fetchFn: fakeFetch(404, JSON.stringify({ error: "No session 'a'." })),
			tokenSource: TOKEN_SOURCE,
			onUnauthorized: () => {},
		});
		const failure = await http.request("sessions").catch((error: unknown) => error);
		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).toBe("No session 'a'.");
		expect(failure).toBeInstanceOf(HttpFailure);
	});

	test("transport failure: one honest line, no body dialect invented", async () => {
		const http = createHttp({
			fetchFn: failingFetch(new TypeError("failed to fetch")),
			tokenSource: TOKEN_SOURCE,
			onUnauthorized: () => {},
		});
		await expect(http.request("sessions")).rejects.toThrow("No se pudo contactar el servidor.");
	});
});

describe("createHttp · the malformed-token backstop (fix-slice-5 review amendment 3)", () => {
	test("a token the Headers API rejects (interior CR/LF — a line-wrapped paste) claims the dialog and rejects honestly, BEFORE any request", async () => {
		const calls: RecordedCall[] = [];
		const order: string[] = [];
		const http = createHttp({
			fetchFn: fakeFetch(200, "{}", calls),
			tokenSource: () => "tok-con\nsalto-adentro", // the line-wrapped paste
			onUnauthorized: () => order.push("callback"),
		});

		// An async body: the build throw is a REJECTION, never a bare crash —
		// with the honest line naming the surface that can fix it.
		await expect(http.request("sessions")).rejects.toThrow(
			"El token guardado no pudo usarse para el encabezado de autorización. Pégalo de nuevo en el diálogo.",
		);

		// The SAME idempotent hook the 401 branch fires — the ONLY token
		// surface must be able to reopen on this page life (a pre-test tree
		// threw synchronously here: no 401, no dialog, ever).
		expect(order).toEqual(["callback"]);
		// The throw happened in header construction, before any transport call.
		expect(calls).toHaveLength(0);
	});

	test("the backstop keeps the card-pinned ordering: the hook claims the dialog BEFORE the rejection settles", async () => {
		const order: string[] = [];
		const http = createHttp({
			fetchFn: fakeFetch(200, "{}"),
			tokenSource: () => "tok-con\nsalto-adentro",
			onUnauthorized: () => order.push("callback"),
		});
		const rejection = http.request("sessions").catch(() => order.push("rejection"));
		await rejection;
		// The same pin the 401 branch carries — a reject-then-hook refactor
		// would mint the surface after a catch already handled the failure.
		expect(order).toEqual(["callback", "rejection"]);
	});

	test("the backstop claims NOTHING when the token is fine or absent — the established paths are untouched", async () => {
		const calls: RecordedCall[] = [];
		const order: string[] = [];
		let token: string | null = "tok-limpio";
		// A bearer-ISH transport: no Authorization header → 401, like the
		// server's guard. Only reachable through the built-headers path.
		const impl = (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
			const headers = init?.headers as Headers;
			const auth = headers.get("Authorization");
			return Promise.resolve(
				auth === null ? new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }) : new Response("{}", { status: 200 }),
			);
		};
		const http = createHttp({
			fetchFn: impl as unknown as typeof fetch,
			tokenSource: () => token,
			onUnauthorized: () => order.push("callback"),
		});
		await http.request("sessions"); // a fine token: header built, request sent, NO claim
		expect(order).toEqual([]);
		token = null;
		await expect(http.request("sessions")).rejects.toThrow("Unauthorized"); // no token: the headerless leg meets the guard…
		expect(order).toEqual(["callback"]); // …whose 401 branch owns it — the hook, not the backstop
	});
});
