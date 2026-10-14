/**
 * Session titling: the FIRST run's first user message becomes the Session
 * row's title, via ONE small model call — no new conf role, no new key (the
 * card's conf `llm.subagents` decision: the cheap tier already exists), and no
 * second write affordance (`setTitle` is card 3's ONLY rename door).
 *
 * **Null-title semantics:** a session whose title is already set (or that does
 * not exist — the run route 404s those first, but the function itself stays
 * honest about it) receives NO model call. Exactly ONE call per untitled
 * session's first run is the whole mechanic.
 *
 * **The model face is structural (`TitleModel`):** `src/server/` never imports
 * a LangChain type — `invoke` with plain chat-shaped objects and reading the
 * reply's own `text`/`content` surface is all the titler ever needs, so the
 * server's dependency direction to the agent layer stays "the conf factory
 * handed one instance over", nothing deeper.
 *
 * **Errors are thrown, never swallowed here.** The caller (the run route)
 * tolerates them deliberately: a titling failure must not fail the run.
 */

import type { SessionStore } from "../../persistence/session-store";

/**
 * The one face of a chat model the titler consumes — structural, so this
 * module (and every `src/server/` consumer) stays free of LangChain imports.
 * `invoke` receives plain `{role, content}` messages, exactly what every
 * provider transport accepts.
 */
export interface TitleModel {
	invoke(messages: { role: string; content: string }[]): Promise<unknown>;
}

/** The titling deps: the store whose row carries the title, and the one model instance. */
export interface TitlingDeps {
	sessions: SessionStore;
	titleModel: TitleModel;
}

/** The short-title cap; a longer model reply truncates (with the trailing trim re-applied). */
const TITLE_MAX = 60;

const TITLE_SYSTEM_PROMPT =
	"Devuelve SOLO un título corto de una línea para la conversación cuyo primer mensaje te paso a " +
	"continuación. Máximo 60 caracteres, sin comillas, sin saltos de línea, en el MISMO idioma del " +
	"mensaje. Sin frases de introducción ni ninguna otra palabra.";

/**
 * Title the session if it has none: one model call, one `setTitle` write.
 * Returns the title that was set — `null` when no call was owed (the row was
 * missing or already titled).
 */
export async function titleSession(deps: TitlingDeps, id: string, firstPrompt: string): Promise<string | null> {
	const row = await deps.sessions.get(id);
	if (row === undefined || row.title !== null) {
		return null;
	}
	const reply = await deps.titleModel.invoke([
		{ role: "system", content: TITLE_SYSTEM_PROMPT },
		{ role: "user", content: firstPrompt },
	]);
	const title = cleanTitle(rawText(reply));
	if (title === "") {
		// A model that returned nothing leaves the title null — the next run's
		// first message (or an operator edit server-side, later) may title it.
		return null;
	}
	await deps.sessions.setTitle(id, title);
	return title;
}

/**
 * The reply's text: the model face is structural, so the reading is defensive —
 * the `text` getter a BaseMessage/chunk carries first, the string `content`
 * second, block-array content flattened, all as unknowns.
 */
function rawText(reply: unknown): string {
	const candidate = reply as { text?: unknown; content?: unknown } | null;
	if (candidate !== null && typeof candidate.text === "string") {
		return candidate.text;
	}
	const content = candidate?.content;
	if (typeof content === "string") {
		return content;
	}
	if (Array.isArray(content)) {
		return content
			.map((block) => {
				const text = block !== null && typeof block === "object" && "text" in block ? (block as { text?: unknown }).text : undefined;
				return typeof text === "string" ? text : "";
			})
			.join("");
	}
	return "";
}

/**
 * The defensive clean: newlines become spaces (a title is one line), runs of
 * whitespace collapse, wrapping quotes (straight, curly, «guillemets», ```) are
 * stripped from the ENDS only — a deliberate phrase may quote inside itself —
 * and the result is capped at `TITLE_MAX`, re-trimmed at the cap.
 */
function cleanTitle(text: string): string {
	const oneLine = text.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
	const endsOnly = oneLine.replace(/^[`"'«“”»]+/, "").replace(/[`"'«“”»]+$/, "");
	const capped = endsOnly.trim().slice(0, TITLE_MAX);
	return capped.trim();
}
