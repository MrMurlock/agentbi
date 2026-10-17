/**
 * The context-tool error shield: `search_company_context` fails NON-lethally.
 *
 * **The problem is upstream infrastructure the repo does not own.** A throwing
 * tool rides langchain's own ToolNode rethrow (`#handleError`, ToolNode.js) and
 * ends the whole run in `run.failed` — a run that, for a documentation search,
 * fails where the subagent could have composed an answer without the corpus.
 * The fatality is pinned in `run-stream.test.ts` for `get_kpi` — the contrast
 * case that must STAY lethal.
 *
 * **The delivery is a langchain custom-tool-call middleware mounted per
 * domain-subagent spec.** `wrapToolCall(request, handler)` sits EXACTLY BEFORE
 * that rethrow: for a scoped tool, catching what escapes `handler(request)` and
 * RETURNING a `ToolMessage` with `status: "error"` hands the canonical text
 * back to the model as a marked tool result and the run CONTINUES — no
 * `run.failed`, no fatal chain. The message shape is deepagents' own
 * `toolError()` helper (status `"error"`, name, `tool_call_id` from the
 * request's tool call), because a bare error STRING reports as
 * `status: "success"` and the error marking is load-bearing.
 *
 * **Scope, deliberately narrow (the card's scope pin):** ONLY
 * `search_company_context` converts. `plot-tools`/`report-tools`/KPI tools
 * keep their THROW discipline — the same machinery, untouched — so a data/tool
 * failure still marks damage where `run.failed`'s run-level honesty is
 * protective. The shield catches at ITS layer: the tool runnable itself still
 * throws (the stream's `on_tool_error` lane and the canonical-text discipline
 * in `errors.ts` stay untouched — the shield is DELIVERY, not text) and the
 * catch keys the message through `mapToolError`, so ToolSurfaceErrors carry
 * their canonical rows verbatim and anything else relays mapped exactly as the
 * tool surface itself would have written it.
 */

import type { AgentMiddleware } from "langchain";
import { ToolMessage } from "@langchain/core/messages";
import { mapToolError } from "./errors";

/**
 * The tool names whose failures the shield converts — context-tools ONLY, the
 * scope pin as a constant the mount and the tests read.
 */
export const CONTEXT_ERROR_SHIELD_TOOL_NAMES = ["search_company_context"] as const;

/** Middleware identity: named for the conversion it owns, not a single surface row. */
export const CONTEXT_ERROR_SHIELD_NAME = "context-error-shield";

/**
 * The shield as ONE middleware instance per construction — mounted on every
 * domain-subagent SPEC (`SubAgent.middleware`, deepagents appends it after the
 * default middleware per subagent), never at the top level: a top-level
 * `createDeepAgent` middleware is delivered only to the root/forked agents and
 * NEVER reaches non-forked domain subagents — which is the only surface
 * `search_company_context` lives on.
 */
export function contextErrorShield(): AgentMiddleware {
	return {
		name: CONTEXT_ERROR_SHIELD_NAME,
		wrapToolCall: async (request, handler) => {
			// The scope check FIRST: an unscoped tool runs molecule-untouched —
			// its throw still rides ToolNode's rethrow and STAYS lethal by design.
			if (!CONTEXT_ERROR_SHIELD_TOOL_NAMES.includes(request.toolCall.name as (typeof CONTEXT_ERROR_SHIELD_TOOL_NAMES)[number])) {
				return handler(request);
			}
			try {
				return await handler(request);
			} catch (error) {
				// deepagents' own `toolError()` reach — without the id there is no
				// ToolMessage the message can be attached to (unreachable in
				// practice: every tool call carries one), so the fatal chain's
				// course stays honest instead of shipping an unmatchable message.
				const toolCallId = request.toolCall?.id;
				if (toolCallId === undefined) {
					throw error;
				}
				const mapped = mapToolError(error);
				return new ToolMessage({
					content: mapped.message,
					name: request.toolCall.name,
					tool_call_id: toolCallId,
					status: "error",
				});
			}
		},
	};
}
