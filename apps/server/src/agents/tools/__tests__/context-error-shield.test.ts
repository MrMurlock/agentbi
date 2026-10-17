/**
 * The context-error shield, unit-level: the conversion contract at the
 * middleware's own seam — catch, map, return the error MARKED ToolMessage.
 *
 * Every case drives the real `wrapToolCall(request, handler)` hook over
 * minimal scripted requests — no graph, no model, no infra. Two scopes:
 *
 * - **The conversion (scoped rows)**: a scoped tool's throw comes BACK as a
 *   `ToolMessage` with `status: "error"`, the request's `tool_call_id` and the
 *   canonical text — `mapToolError`'s mapping, so ToolSurfaceErrors (the
 *   unavailable-corpus row) carry their operator instruction verbatim and an
 *   unrecognized failure relays mapped exactly as the tool surface would have
 *   written it.
 * - **The scope line (the contrast rows)**: a NON-scoped tool's throw
 *   PROPAGATES unchanged out of the shield — the get_kpi fatality's course —
 *   and a successful scoped call passes the handler's own message through
 *   untouched, no wrap, no marking.
 */

import { describe, expect, test } from "bun:test";
import type { AgentMiddleware } from "langchain";
import { ToolMessage } from "@langchain/core/messages";
import { CONTEXT_ERROR_SHIELD_TOOL_NAMES, contextErrorShield } from "../context-error-shield";
import { contextUnavailableError, mapToolError, ToolSurfaceError } from "../errors";

type ShieldHook = NonNullable<AgentMiddleware["wrapToolCall"]>;
type ShieldRequest = Parameters<ShieldHook>[0];
type ShieldHandler = Parameters<ShieldHook>[1];

/** The repair row, byte-for-byte as errors.ts composes it — the canonical text the shield must deliver. */
const REPAIR_ROW =
	"Company context is not imported. Ask the operator to run: bun run db:docs:import " +
	"(stop the server first — DuckDB is single-writer).";

function requestOf(toolName: string, callId: string): ShieldRequest {
	return {
		toolCall: { name: toolName, args: { query: "política de crédito" }, id: callId },
		tool: undefined,
		state: {},
		runtime: {},
	} as unknown as ShieldRequest;
}

/** The shield under test, freshly built each case (the factory is the construction seam). */
function shield(): NonNullable<AgentMiddleware["wrapToolCall"]> {
	const middleware = contextErrorShield();
	return middleware.wrapToolCall as NonNullable<AgentMiddleware["wrapToolCall"]>;
}

/** Reject a call and hand back the rejection — the lane the conversion cases read. The hook may return synchronously (a `PromiseOrValue` return), so the observation wraps whatever it gave. */
async function rejectionOf(call: () => unknown): Promise<unknown> {
	return await Promise.resolve(call()).then(
		() => null,
		(error: unknown) => error,
	);
}

const throwingHandler = (error: unknown): ShieldHandler =>
	async () => {
		throw error;
	};

describe("the shield's conversion — scoped tool rows", () => {
	test("the unavailable-corpus throw returns an error-marked ToolMessage: status, tool_call_id, name, canonical row", async () => {
		const result = await shield()(
			requestOf("search_company_context", "call-ctx-1"),
			throwingHandler(contextUnavailableError("company-context")),
		);

		expect(result).toBeInstanceOf(ToolMessage);
		const message = result as ToolMessage;
		// The marking is load-bearing: a bare error string reports as success.
		expect(message.status).toBe("error");
		expect(message.tool_call_id).toBe("call-ctx-1");
		expect(message.name).toBe("search_company_context");
		expect(message.content).toBe(REPAIR_ROW);
	});

	test("an unrecognized throw relays through mapToolError — the same single mapper the tool surface uses", async () => {
		const rawFacade = new Error(`Unknown collection "company-context"`);
		const mapped = mapToolError(rawFacade);

		const result = await shield()(
			requestOf("search_company_context", "call-ctx-2"),
			throwingHandler(rawFacade),
		);

		expect(result).toBeInstanceOf(ToolMessage);
		const message = result as ToolMessage;
		expect(message.status).toBe("error");
		expect(message.tool_call_id).toBe("call-ctx-2");
		// no-paraphrase: the relay is verbatim (the table's rule), text equal to the mapper's.
		expect(String(message.content)).toBe(mapped.message);
	});

	test("a successful scoped call passes the handler's own ToolMessage through — untouched, unmarked", async () => {
		const hits = new ToolMessage({
			content: "0.90 | credit-policy.md | invoices are paid within thirty days…",
			name: "search_company_context",
			tool_call_id: "call-ctx-3",
			status: "success",
		});
		const identityHandler: ShieldHandler = async () => hits;

		const result = await shield()(requestOf("search_company_context", "call-ctx-3"), identityHandler);

		expect(result).toBe(hits);
	});
});

describe("the scope line — the contrast rows", () => {
	test("the scope list names search_company_context and nothing else", () => {
		expect([...CONTEXT_ERROR_SHIELD_TOOL_NAMES]).toEqual(["search_company_context"]);
	});

	test("an UNscoped tool's throw propagates unchanged — the get_kpi fatality keeps its course", async () => {
		const fatal = new ToolSurfaceError("No KPI 'revenue'. Available: call list_kpis.");

		const rejection = await rejectionOf(() => shield()(requestOf("get_kpi", "call-kpi"), throwingHandler(fatal)));

		expect(rejection).toBe(fatal);
	});

	test("a scoped throw WITHOUT a tool-call id stays unconverted — nothing to attach the message to", async () => {
		const raw = new Error("Unknown collection");
		const noIdRequest = {
			toolCall: { name: "search_company_context", args: {}, id: undefined },
			tool: undefined,
			state: {},
			runtime: {},
		} as unknown as ShieldRequest;

		const rejection = await rejectionOf(() => shield()(noIdRequest, throwingHandler(raw)));

		expect(rejection).toBe(raw);
	});
});
