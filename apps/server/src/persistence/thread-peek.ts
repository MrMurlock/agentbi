/**
 * Thread read-back: the honest shape over the saver's own state API.
 *
 * `readThreadMessages` reads the LATEST checkpoint of a thread (`getTuple`
 * returns the newest one per verification) and maps its message channel — the
 * ROOT thread ONLY: subgraph namespaces are explicitly out of scope, and a
 * checkpoint's `messages` channel is where the root graph's message state
 * lives — into the caller-facing shape the messages route serves:
 *
 * - `role: "user"` — a HumanMessage, text content;
 * - `role: "ai"` — an AIMessage. One WITH `tool_calls` still surfaces (its
 *   text may be empty): the frontend rebuilds root-level tool activity for
 *   OLD threads from `toolCalls` (`{ id, name, args }`). An ai turn holding
 *   neither text nor tool calls stays filtered.
 * - `role: "tool"` — a ToolMessage result: `toolCallId` + `toolName` +
 *   `status` (langchain's own, `error` verbatim, anything else → `ok`) +
 *   `content` stringified when it is not already a string (same rule the
 *   run-stream's `toolMessageDetail` uses), CAPPED at 4000 chars so a huge
 *   result cannot blow the payload — capped ends carry a ` …[truncated]`
 *   marker.
 *
 * Ordering is the checkpoint's message order, untouched. Only these three
 * roles come back; any other message kind stays filtered, as before. NO
 * per-message timestamps (locked out of scope). The mapping is pure beside
 * the saver call: the saver is the only dependency, the shape is caller-
 * facing, and the two can never drift into a second honest reading.
 */

import {
	isAIMessage,
	isBaseMessage,
	type BaseMessage,
	isToolMessage,
} from "@langchain/core/messages";
import type { BaseCheckpointSaver } from "@langchain/langgraph";

/** The content cap on a tool result entry: payloads stay sane across old threads. */
const TOOL_CONTENT_MAX_CHARS = 4000;

const TRUNCATION_MARKER = " …[truncated]";

/** One turn of a thread, its honest caller-facing shape. */
export interface ThreadMessage {
	role: "user" | "ai" | "tool";
	content: string;
	/** An ai turn's own tool_calls — the root-level activity the frontend rebuilds. */
	toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
	/** Tool-result fields (role "tool" only). */
	toolCallId?: string;
	toolName?: string;
	status?: "ok" | "error";
}

/**
 * The thread's user/ai/tool turns, oldest first. An unstarted thread (no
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
	if (kind === "tool") {
		if (!isToolMessage(raw)) {
			return null;
		}
		return {
			role: "tool",
			toolCallId: raw.tool_call_id,
			toolName: raw.name ?? "",
			status: raw.status === "error" ? "error" : "ok",
			content: toolResultContent(raw),
		};
	}
	if (kind === "ai") {
		// A tool-calling ai turn IS part of the honest read now: it drives the
		// root-level tool activity the frontend rebuilds for old threads, and
		// it may hold empty text while doing only that. An ai turn with
		// neither text nor tool calls is still nothing anyone asked about.
		const toolCalls = isAIMessage(raw) ? raw.tool_calls : undefined;
		const mapped = Array.isArray(toolCalls)
			? toolCalls.map((call) => ({
					id: call.id ?? "",
					name: call.name,
					args: (call.args ?? {}) as Record<string, unknown>,
				}))
			: [];
		const text = textContent(raw);
		if (mapped.length === 0 && text.trim().length === 0) {
			return null;
		}
		return mapped.length > 0 ? { role: "ai", content: text, toolCalls: mapped } : { role: "ai", content: text };
	}
	return null; // system prompts, synthetic kinds — excluded by shape
}

/** `.text` is the BaseMessage getter: a string content stays, a block array flattens — same rule as `lastAiText`. */
function textContent(message: BaseMessage): string {
	return message.text ?? "";
}

/** A tool result's content: a string stays, anything else is stringified, and everything is capped. */
function toolResultContent(message: BaseMessage): string {
	let value: string;
	if (typeof message.content === "string") {
		value = message.content;
	} else {
		try {
			value = JSON.stringify(message.content) ?? "[unstringifiable]";
		} catch {
			value = "[unstringifiable]";
		}
	}
	if (value.length > TOOL_CONTENT_MAX_CHARS) {
		return `${value.slice(0, TOOL_CONTENT_MAX_CHARS)}${TRUNCATION_MARKER}`;
	}
	return value;
}
