/**
 * Session titling, offline: the one-call-once mechanic over a fake model, and
 * the defensive clean. The model fake is structural (the `TitleModel` face —
 * `invoke` in, an unknown shape out), which is exactly what `titling.ts`
 * consumes; no LangChain type anywhere in the suite, mirroring the module.
 */

import { describe, expect, test } from "bun:test";
import { memorySessionStore } from "./memory-session-store";
import { titleSession, type TitlingDeps } from "../sessions/titling";

/** A fake chat model: records its calls, answers with a chosen raw reply shape. */
function fakeModel(reply: () => unknown): {
	calls: { role: string; content: string }[][];
	model: { invoke: (messages: { role: string; content: string }[]) => Promise<unknown> };
} {
	const calls: { role: string; content: string }[][] = [];
	return {
		calls,
		model: {
			invoke: async (messages) => {
				calls.push([...messages]);
				return reply();
			},
		},
	};
}

function titledDeps(model: TitlingDeps["titleModel"]): TitlingDeps {
	return { sessions: memorySessionStore(), titleModel: model };
}

describe("titleSession — the one-call mechanic", () => {
	test("an untitled session gets ONE call, whose title lands in the row", async () => {
		const deps = titledDeps(fakeModel(() => ({ content: '"Mi Título Yunior"' })).model);
		await deps.sessions.create("s1");
		const title = await titleSession(deps, "s1", "¿Cuántos pedidos hubo en diciembre?");
		expect(title).toBe("Mi Título Yunior");
		expect((await deps.sessions.get("s1"))?.title).toBe("Mi Título Yunior");
	});

	test("the model call carries the system+user prompt: the system prompt says short/one-line/same-language, and the USER content is the first prompt", async () => {
		const { calls, model } = fakeModel(() => ({ content: "Título" }));
		const deps = titledDeps(model);
		await deps.sessions.create("s1");
		await titleSession(deps, "s1", "primer mensaje");
		expect(calls).toHaveLength(1);
		const messages = calls[0] as { role: string; content: string }[];
		expect(messages).toHaveLength(2);
		expect(messages[0]?.role).toBe("system");
		expect(messages[0]?.content).toContain("60");
		expect(messages[0]?.content).toContain("idioma");
		expect(messages[1]?.role).toBe("user");
		expect(messages[1]?.content).toBe("primer mensaje");
	});

	test("an ALREADY-titled session gets no model call at all", async () => {
		const { calls, model } = fakeModel(() => ({ content: "Otro" }));
		const deps = titledDeps(model);
		await deps.sessions.create("s1");
		await deps.sessions.setTitle("s1", "título existente");
		const title = await titleSession(deps, "s1", "primer mensaje");
		expect(title).toBe(null);
		expect(calls).toHaveLength(0);
		expect((await deps.sessions.get("s1"))?.title).toBe("título existente");
	});

	test("an unknown session returns null and calls nothing", async () => {
		const { calls, model } = fakeModel(() => ({ content: "Título" }));
		const deps = titledDeps(model);
		expect(await titleSession(deps, "ghost", "primer mensaje")).toBe(null);
		expect(calls).toHaveLength(0);
	});

	test("a model that returns NOTHING leaves the title null (and no write)", async () => {
		const deps = titledDeps(fakeModel(() => ({ content: "" })).model);
		await deps.sessions.create("s1");
		expect(await titleSession(deps, "s1", "primer mensaje")).toBe(null);
		expect((await deps.sessions.get("s1"))?.title).toBe(null);
	});

	test("errors are THROWN here (the run route tolerates them), never swallowed into a title", async () => {
		const deps = titledDeps({
			invoke: async () => {
				throw new Error("network down");
			},
		});
		await deps.sessions.create("s1");
		await expect(titleSession(deps, "s1", "primer mensaje")).rejects.toThrow("network down");
	});
});

describe("the defensive clean (rawReply → title)", () => {
	test("newlines become spaces; runs of whitespace collapse; wrapping quotes and backticks strip", async () => {
		const deps = titledDeps(fakeModel(() => ({ content: '  "Pedidos\npor\n   mes"  ' })).model);
		await deps.sessions.create("s1");
		expect(await titleSession(deps, "s1", "primer mensaje")).toBe("Pedidos por mes");
	});

	test("the text getter (BaseMessage shape) wins over content; the reply is read defensively", async () => {
		const deps = titledDeps(fakeModel(() => ({ text: "Título vía text", content: "ignorable" })).model);
		await deps.sessions.create("s1");
		expect(await titleSession(deps, "s1", "primer mensaje")).toBe("Título vía text");
	});

	test("block-array content flattens to its member texts", async () => {
		const deps = titledDeps(
			fakeModel(() => ({ content: [{ type: "text", text: "Bloque" }, { type: "other", text: "Ahí" }] })).model,
		);
		await deps.sessions.create("s1");
		expect(await titleSession(deps, "s1", "primer mensaje")).toBe("BloqueAhí");
	});

	test("a longer than 60-char title truncates at 60, re-trimmed", async () => {
		const long = `X${"y".repeat(80)}`;
		const deps = titledDeps(fakeModel(() => ({ content: long })).model);
		await deps.sessions.create("s1");
		const title = (await titleSession(deps, "s1", "primer mensaje")) as string;
		expect(title.length).toBe(60);
		expect(title.endsWith(" ")).toBe(false);
	});
});
