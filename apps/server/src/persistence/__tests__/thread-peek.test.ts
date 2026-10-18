/**
 * `thread-peek`'s honest mapping, OFFLINE — over a fake `BaseCheckpointSaver`
 * whose `getTuple` hands back pre-built LangChain messages (the real suite
 * that exercises REAL checkpoint storage is
 * `src/__tests__/persistence.integration.test.ts`).
 *
 * The contract pinned here:
 * - roles user/ai/tool, checkpoint message order preserved;
 * - an ai message with tool_calls surfaces WITH `toolCalls` (id, name, args);
 * - a ToolMessage surfaces as role "tool" — toolCallId, toolName, status
 *   (`error` verbatim, absent/"success" → "ok"), content stringified when it
 *   is not a string, and CAPPED at 4000 chars with the truncation marker;
 * - ai empties-without-tool-calls and non-BaseMessage entries stay filtered;
 * - a thread with no checkpoint reads back as an empty list.
 */

import { describe, expect, test } from "bun:test";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { readThreadMessages } from "../thread-peek";

/** The minimal saver the mapping may touch: `getTuple` returning a fixed channel bag (or nothing). */
function fakeSaver(messages: unknown[]): BaseCheckpointSaver {
	return {
		getTuple: async () => ({
			checkpoint: { channel_values: { messages } },
		}),
	} as unknown as BaseCheckpointSaver;
}

const EMPTY_SAVER = {
	getTuple: async () => undefined,
} as unknown as BaseCheckpointSaver;

describe("readThreadMessages — the mapping's contract", () => {
	test("an ai message with two tool_calls surfaces them with args, beside the substantive turns", async () => {
		const saver = fakeSaver([
			new HumanMessage("¿Cómo va el comercial?"),
			new AIMessage({
				content: "",
				tool_calls: [
					{ name: "get_kpi", args: { kpiId: "money_moved" }, id: "call-1" },
					{ name: "task", args: { description: "el análisis", subagent_type: "domain-comercial" }, id: "call-2" },
				],
			}),
			new AIMessage({ content: "el agregado final" }),
		]);
		const messages = await readThreadMessages(saver, "t");
		expect(messages.map((m) => m.role)).toEqual(["user", "ai", "ai"]);
		expect(messages[1]?.toolCalls).toEqual([
			{ id: "call-1", name: "get_kpi", args: { kpiId: "money_moved" } },
			{ id: "call-2", name: "task", args: { description: "el análisis", subagent_type: "domain-comercial" } },
		]);
		expect(messages[1]?.content).toBe("");
		expect(messages[2]?.content).toBe("el agregado final");
		expect(messages[2]?.toolCalls).toBeUndefined();
	});

	test("a ToolMessage surfaces as role 'tool': toolCallId, toolName, status 'ok', string content verbatim", async () => {
		const saver = fakeSaver([
			new ToolMessage({ name: "get_kpi", tool_call_id: "call-1", content: '{"rows": 4}' }),
			new ToolMessage({ name: "operate_reference", tool_call_id: "call-2", content: ["un", "texto"] as unknown as string, status: "success" }),
		]);
		const messages = await readThreadMessages(saver, "t");
		expect(messages.map((m) => m.role)).toEqual(["tool", "tool"]);
		expect(messages[0]?.toolCallId).toBe("call-1");
		expect(messages[0]?.toolName).toBe("get_kpi");
		expect(messages[0]?.status).toBe("ok");
		expect(messages[0]?.content).toBe('{"rows": 4}');
		// A non-string content is stringified; an explicit "success" status maps to "ok".
		expect(messages[1]?.content).toBe(JSON.stringify(["un", "texto"]));
		expect(messages[1]?.status).toBe("ok");
	});

	test("an errored ToolMessage pins status 'error'", async () => {
		const saver = fakeSaver([
			new ToolMessage({ name: "search_company_context", tool_call_id: "call-9", content: "el corpus no está disponible", status: "error" }),
		]);
		const messages = await readThreadMessages(saver, "t");
		expect(messages[0]?.status).toBe("error");
		expect(messages[0]?.toolCallId).toBe("call-9");
		expect(messages[0]?.toolName).toBe("search_company_context");
		expect(messages[0]?.content).toBe("el corpus no está disponible");
	});

	test("the full activity order of ONE delegation round trip is preserved, checkpoint order untouched", async () => {
		const saver = fakeSaver([
			new HumanMessage("la pregunta"),
			new AIMessage({ content: "", tool_calls: [{ name: "task", args: { description: "d" }, id: "c" }] }),
			new ToolMessage({ name: "task", tool_call_id: "c", content: "la respuesta del subagente" }),
			new AIMessage({ content: "el agregado final" }),
		]);
		const messages = await readThreadMessages(saver, "t");
		expect(messages).toEqual([
			{ role: "user", content: "la pregunta" },
			{ role: "ai", content: "", toolCalls: [{ id: "c", name: "task", args: { description: "d" } }] },
			{ role: "tool", toolCallId: "c", toolName: "task", status: "ok", content: "la respuesta del subagente" },
			{ role: "ai", content: "el agregado final" },
		]);
	});

	test("oversized tool content is capped at 4000 chars with the truncation marker", async () => {
		const saver = fakeSaver([
			new ToolMessage({ name: "read_reference", tool_call_id: "c", content: "r".repeat(5000) }),
		]);
		const messages = await readThreadMessages(saver, "t");
		expect(messages[0]?.content.length).toBe(4000 + " …[truncated]".length);
		expect(messages[0]?.content.startsWith("r".repeat(4000))).toBe(true);
		expect(messages[0]?.content.endsWith(" …[truncated]")).toBe(true);
	});

	test("ai empties WITHOUT tool_calls, system prompts and non-message entries stay filtered", async () => {
		const saver = fakeSaver([
			new SystemMessage("instrucciones del sistema"),
			new AIMessage({ content: "" }),
			{ not: "a message" },
			new HumanMessage("la pregunta real"),
		]);
		const messages = await readThreadMessages(saver, "t");
		expect(messages).toEqual([{ role: "user", content: "la pregunta real" }]);
	});

	test("a thread that never ran reads back empty", async () => {
		expect(await readThreadMessages(EMPTY_SAVER, "t")).toEqual([]);
		expect(await readThreadMessages(fakeSaver("not-an-array" as unknown as []), "t")).toEqual([]);
	});
});
