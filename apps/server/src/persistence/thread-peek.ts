/**
 * Thread read-back: the honest shape over the saver's own state API.
 *
 * `readThreadMessages` reads the LATEST checkpoint of a thread (`getTuple`
 * returns the newest one per verification) and maps its message channel into
 * exactly `{ role: "user" | "ai"; content: string }[]` — tool results, the
 * intermediate tool-calling ai turns a REAL run records (they carry
 * `tool_calls`, or hold no text at all), and every other message kind left
 * out; block content stringified the way the runtime's `lastAiText` does (a
 * string content stays, a block array flattens to its text), and NO per-message timestamps (locked out of scope). The
 * mapping is pure beside the saver call: the saver is the only dependency,
 * the shape is caller-facing, and the two can never drift into a second
 * honest reading.
 */

import {
	isAIMessage,
	isBaseMessage,
	type BaseMessage,
} from "@langchain/core/messages";
import type { BaseCheckpointSaver } from "@langchain/langgraph";

/** One turn of a thread, its honest caller-facing shape. */
export interface ThreadMessage {
	role: "user" | "ai";
	content: string;
}

/**
 * The thread's user/ai turns, oldest first. An unstarted thread (no
 * checkpoint) reads back empty — absence is an empty list, not a throw.
 */
export async function readThreadMessages(
	saver: BaseCheckpointSaver,
	threadId: string,
): Promise<ThreadMessage[]> {
	const tuple = await saver.getTuple({ configurable: { thread_id: threadId } });
	if (tuple === undefined) {
		return [];
	}
	// The messages channel: langgraph's root message state lives here (the
	// agent graph's own state key), revived by the saver's serializer into
	// real LangChain messages.
	const raw = tuple.checkpoint.channel_values["messages"];
	if (!Array.isArray(raw)) {
		return [];
	}
	return raw
		.map(toThreadMessage)
		.filter((message): message is ThreadMessage => message !== null);
}

/** Only a message whose shape belongs to the honest read comes back. */
function toThreadMessage(raw: unknown): ThreadMessage | null {
	if (!isBaseMessage(raw)) {
		return null;
	}
	const kind = raw.getType();
	if (kind === "human") {
		return { role: "user", content: textContent(raw) };
	}
	if (kind === "ai") {
		// The intermediate control flow a REAL run records: tool-calling ai
		// turns (tool_calls set), typically with EMPTY text, driving a
		// delegation or a tool round trip. The honest shape reads the
		// conversation, not the control flow — a turn carrying tool_calls or
		// holding no substance is not a turn anyone asked about.
		const text = textContent(raw);
		const toolCalls = isAIMessage(raw) ? raw.tool_calls : undefined;
		if (
			(Array.isArray(toolCalls) && toolCalls.length > 0) ||
			text.trim().length === 0
		) {
			return null;
		}
		return { role: "ai", content: text };
	}
	return null; // tool results, system prompts, synthetic kinds — excluded by shape
}

/** `.text` is the BaseMessage getter: a string content stays, a block array flattens — same rule as `lastAiText`. */
function textContent(message: BaseMessage): string {
	return message.text ?? "";
}
