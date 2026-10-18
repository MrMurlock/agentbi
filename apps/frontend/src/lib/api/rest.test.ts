/**
 * The slice-1 REST suite, over fake fetches through the real wrapper — the six
 * non-run methods' happy paths (including the server's superset row
 * tolerance), the plots 404 → `UnknownPlotError` mapping (and ONLY 404), and
 * the server's messages reaching consumers verbatim through plain rejections.
 */

import { describe, expect, test } from "bun:test";
import { createHttp, HttpFailure } from "./http.js";
import { createRestApi } from "./rest.js";
import { UnknownPlotError } from "./types.js";

interface FakeRoute {
	match: RegExp;
	status: number;
	body: string;
	method?: string;
}

interface RecordedCall {
	url: string;
	init: RequestInit;
}

/** One fake fetch answering each call by the first matching scripted route. */
function scriptedFetch(routes: FakeRoute[]): { fetch: typeof fetch; calls: RecordedCall[] } {
	const calls: RecordedCall[] = [];
	const impl = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const call = { url: String(url), init: init ?? {} };
		calls.push(call);
		const route = routes.find(
			(candidate) => candidate.match.test(call.url) && (candidate.method ?? "GET") === ((call.init.method as string | undefined) ?? "GET"),
		);
		if (route === undefined) throw new Error(`fakeFetch: no scripted route for ${call.init.method ?? "GET"} ${call.url}`);
		return Promise.resolve(new Response(route.body, { status: route.status }));
	};
	return { fetch: impl as unknown as typeof fetch, calls };
}

/** The wiring under test: the real wrapper over the scripted fetch, the rest client over it. */
function client(routes: FakeRoute[]): { api: ReturnType<typeof createRestApi>; calls: RecordedCall[] } {
	const { fetch, calls } = scriptedFetch(routes);
	const http = createHttp({
		fetchFn: fetch,
		tokenSource: () => "suite-token",
		onUnauthorized: () => {},
	});
	return { api: createRestApi({ http }), calls };
}

describe("rest · sessions", () => {
	test("listSessions: the superset row reduces to the summary subset — extras never copied", async () => {
		const { api } = client([
			{
				match: /\/api\/sessions$/,
				status: 200,
				// [pointer · apps/server sessions.ts 201/list row] — createdAt/updatedAt are the known extras; `mystery` stands for any unknown one.
				body: JSON.stringify([
					{ id: "s1", title: "Título", lastMessage: "última", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z", mystery: true },
					{ id: "s2", title: null, lastMessage: null },
				]),
			},
		]);
		const rows = await api.listSessions();
		expect(rows).toEqual([
			{ id: "s1", title: "Título", lastMessage: "última" },
			{ id: "s2", title: null, lastMessage: null },
		]);
	});

	test("createSession: POSTs {id} as JSON with the bearer header, answers the summary subset", async () => {
		const { api, calls } = client([
			{
				match: /\/api\/sessions$/,
				method: "POST",
				status: 201,
				body: JSON.stringify({ id: "uuid-1", title: null, lastMessage: null, createdAt: "2026-01-01T00:00:00.000Z" }),
			},
		]);
		const row = await api.createSession("uuid-1");
		expect(row).toEqual({ id: "uuid-1", title: null, lastMessage: null });
		const call = calls[0];
		expect(call?.url).toBe("/api/sessions");
		expect(call?.init.method).toBe("POST");
		expect(call?.init.body).toBe(JSON.stringify({ id: "uuid-1" }));
		expect((call?.init.headers as Headers).get("Content-Type")).toBe("application/json");
		expect((call?.init.headers as Headers).get("Authorization")).toBe("Bearer suite-token");
	});

	test("getThread: the read-back comes back with the seam's fields per contract", async () => {
		const { api } = client([
			{
				match: /\/api\/sessions\/abc-1\/messages$/,
				status: 200,
				body: JSON.stringify([
					{ role: "user", content: "pregunta", mystery: true },
					{
						role: "ai",
						content: "respuesta plot:9f8e7d6c5b4a3210",
						toolCalls: [{ id: "call-1", name: "get_kpi", args: { kpiId: "x" } }],
					},
					{ role: "tool", toolCallId: "call-1", toolName: "get_kpi", status: "error", content: "no disponible", mystery: 7 },
				]),
			},
		]);
		const messages = await api.getThread("abc-1");
		// The prose fields and the tool surface ride through; unknown extras never reach `ThreadMessage`.
		expect(messages).toEqual([
			{ role: "user", content: "pregunta" },
			{
				role: "ai",
				content: "respuesta plot:9f8e7d6c5b4a3210",
				toolCalls: [{ id: "call-1", name: "get_kpi", args: { kpiId: "x" } }],
			},
			{ role: "tool", toolCallId: "call-1", toolName: "get_kpi", status: "error", content: "no disponible" },
		]);
	});

	test("per-id paths carry the URL-encoded id", async () => {
		const { api, calls } = client([{ match: /\/api\/sessions\/a%2Fb%3Fc\/messages$/, status: 200, body: "[]" }]);
		await api.getThread("a/b?c");
		expect(calls[0]?.url).toBe("/api/sessions/a%2Fb%3Fc/messages");
	});
});

describe("rest · reports", () => {
	test("getReports: name/size/mtime rows pass through as the seam's ReportSummary", async () => {
		const { api } = client([
			{
				match: /\/api\/reports$/,
				status: 200,
				body: JSON.stringify([{ name: "ejecutivo-demo-20260101T000000Z.md", size: 42, mtime: "2026-01-01T00:00:00.000Z" }]),
			},
		]);
		const reports = await api.getReports();
		expect(reports).toEqual([{ name: "ejecutivo-demo-20260101T000000Z.md", size: 42, mtime: "2026-01-01T00:00:00.000Z" }]);
	});

	test("getReport: the markdown body is the promise's text", async () => {
		const { api } = client([
			{ match: /\/api\/reports\/ejecutivo-demo-20260101T000000Z\.md$/, status: 200, body: "## Gráficos\n\nplot:9f8e7d6c5b4a3210" },
		]);
		expect(await api.getReport("ejecutivo-demo-20260101T000000Z.md")).toBe("## Gráficos\n\nplot:9f8e7d6c5b4a3210");
	});

	test("unknown report: the server's 404 message rejects verbatim, plainly", async () => {
		const { api } = client([
			{ match: /\/api\/reports\//, status: 404, body: JSON.stringify({ error: "No file 'falta.md'." }) },
		]);
		const error = await api.getReport("falta.md").catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toBe("No file 'falta.md'.");
		expect(error).not.toBeInstanceOf(UnknownPlotError);
	});
});

describe("rest · plots (the seam's one typed error)", () => {
	test("the SVG text is the promise's value", async () => {
		const { api } = client([{ match: /\/api\/plots\/9f8e7d6c5b4a3210\.svg$/, status: 200, body: '<svg id="9f8e7d6c5b4a3210"/>' }]);
		expect(await api.getPlotAsset("9f8e7d6c5b4a3210")).toBe('<svg id="9f8e7d6c5b4a3210"/>');
	});

	test("404 → UnknownPlotError carrying the requested id — not the server's message", async () => {
		const { api } = client([
			{ match: /\/api\/plots\//, status: 404, body: JSON.stringify({ error: "No file 'deadbeef00000000.svg'." }) },
		]);
		const error = await api.getPlotAsset("deadbeef00000000").catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(UnknownPlotError);
		expect((error as UnknownPlotError).plotId).toBe("deadbeef00000000");
	});

	test("a 5xx stays a PLAIN rejection — never the typed miss (the cache must keep it retryable)", async () => {
		const { api } = client([{ match: /\/api\/plots\//, status: 503, body: "" }]);
		const error = await api.getPlotAsset("9f8e7d6c5b4a3210").catch((caught: unknown) => caught);
		expect(error).not.toBeInstanceOf(UnknownPlotError);
		expect((error as Error).message).toBe("Error del servidor (503).");
	});

	test("a transport failure stays a PLAIN rejection — never the typed miss", async () => {
		const impl = (): Promise<Response> => Promise.reject(new TypeError("failed to fetch"));
		const http = createHttp({ fetchFn: impl as unknown as typeof fetch, tokenSource: () => "t", onUnauthorized: () => {} });
		const api = createRestApi({ http });
		const error = await api.getPlotAsset("9f8e7d6c5b4a3210").catch((caught: unknown) => caught);
		expect(error).not.toBeInstanceOf(UnknownPlotError);
		expect((error as Error).message).toBe("No se pudo contactar el servidor.");
	});

	test("a 401 stays a PLAIN rejection — auth failures are not plot misses", async () => {
		const { api } = client([{ match: /\/api\/plots\//, status: 401, body: JSON.stringify({ error: "Unauthorized" }) }]);
		const error = await api.getPlotAsset("9f8e7d6c5b4a3210").catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(HttpFailure);
		expect(error).not.toBeInstanceOf(UnknownPlotError);
	});
});
