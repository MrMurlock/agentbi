/**
 * The one LLM adapter: an OpenAI-compatible client against the OpenCode Zen
 * "go" endpoint.
 *
 * The card ruled out an Ollama adapter and the provider change rules out the
 * Google one, so this is the only transport. The model id is a parameter, never a
 * constant: the endpoint offers 29 models and the one to use is a decision, not
 * an assumption.
 *
 * ## The session invariant
 *
 * `x-opencode-session` makes the provider thread one conversation, which is what
 * lets a retry continue the session instead of re-sending the whole prompt. It
 * only works if the id is scoped correctly, and the failure mode is quiet: an id
 * captured per *call* costs the same as no session at all, and an id captured at
 * module load would be reused by every run and leak state between generations.
 *
 * So the id is created **once per client** — one client is one run — and every
 * call that client makes carries it. This is pinned by tests rather than by a
 * comment, because it is the same class of defect as the frozen import-time tool
 * descriptions the design deleted: a value captured at the wrong scope, silently
 * destroying the feature it exists to provide.
 */

/** One turn of the conversation, as the endpoint sees it. */
export interface LLMRequest {
	prompt: string;
	/** The run's session id. Every call in a run carries the same value. */
	sessionId: string;
}

export interface LLMResponse {
	text: string;
	usage?: TokenUsage;
}

export interface TokenUsage {
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
}

/** The transport, injected so the session invariant is testable without a network. */
export type LLMTransport = (request: LLMRequest) => Promise<LLMResponse>;

export interface LLMClient {
	/** The run's session id, stable for the life of this client. */
	readonly sessionId: string;
	readonly modelName: string;
	/** One turn. Usage is accumulated whether or not the caller reads it. */
	generate(prompt: string): Promise<string>;
	/** Per-call usage in call order; the pilot reports it. */
	readonly calls: { prompt: string; usage?: TokenUsage }[];
}

/** A fresh session id. One per run, never one per call. */
export function createSessionId(): string {
	return crypto.randomUUID();
}

export const ZEN_BASE_URL = "https://opencode.ai/zen/go/v1";
export const ZEN_USER_AGENT = "my-sql-agent/0.1";

export interface ZenClientOptions {
	/** Model id. The endpoint's catalogue is the source of truth, not this file. */
	model?: string;
	apiKey?: string;
	baseURL?: string;
	/**
	 * Session id for this run. Supply one to thread a session across clients;
	 * omit it and a fresh one is created here — once, at construction.
	 */
	sessionId?: string;
	/** Transport override; defaults to the real endpoint. */
	transport?: LLMTransport;
}

function readApiKey(explicit?: string): string {
	const key = explicit ?? process.env.OPENCODE_API_KEY;
	if (key === undefined || key.trim() === "") {
		throw new Error(
			"OPENCODE_API_KEY is required: a pilot that did not run is worth reporting, not faking",
		);
	}
	return key;
}

/** The real transport. The only place the endpoint is named. */
function zenTransport(model: string, apiKey: string, baseURL: string, sessionId: string): LLMTransport {
	// Imported lazily so the module's types load without the dependency in a
	// non-network context; the client is constructed once per run either way.
	return async (request: LLMRequest): Promise<LLMResponse> => {
		const { ChatOpenAI } = await import("@langchain/openai");
		const llm = new ChatOpenAI({
			model,
			temperature: 0,
			apiKey,
			configuration: {
				baseURL,
				defaultHeaders: {
					"User-Agent": ZEN_USER_AGENT,
					"x-opencode-session": request.sessionId,
				},
			},
			// For OpenAI-compatible endpoints that do not implement stream_options.
			streamUsage: false,
		});
		const response = await llm.invoke(request.prompt);
		return {
			text: contentToText(response.content),
			usage: readTokenUsage(response),
		};
	};
}

function contentToText(content: unknown): string {
	if (typeof content === "string") {
		return content;
	}
	if (Array.isArray(content)) {
		return content
			.map((block) => {
				if (typeof block === "string") {
					return block;
				}
				if (block !== null && typeof block === "object") {
					const text = (block as { text?: unknown }).text;
					return typeof text === "string" ? text : "";
				}
				return "";
			})
			.join("");
	}
	return content === null || content === undefined ? "" : String(content);
}

/**
 * Usage arrives under `response_metadata.tokenUsage`, not `usage_metadata` — the
 * OpenAI-compatible shape. With `streamUsage: false` it is still populated, so
 * token accounting survives the switch; only the key name changed.
 */
function readTokenUsage(response: unknown): TokenUsage | undefined {
	const metadata = (response as { response_metadata?: { tokenUsage?: unknown } }).response_metadata;
	const usage = metadata?.tokenUsage as
		| { promptTokens?: number; completionTokens?: number; totalTokens?: number }
		| undefined;
	if (usage === undefined || usage.promptTokens === undefined) {
		return undefined;
	}
	return {
		promptTokens: usage.promptTokens,
		completionTokens: usage.completionTokens ?? 0,
		totalTokens: usage.totalTokens ?? (usage.promptTokens + (usage.completionTokens ?? 0)),
	};
}

/**
 * One client is one run: one session id, created here and never re-derived.
 */
export function createZenClient(options: ZenClientOptions = {}): LLMClient {
	const model = options.model ?? "mimo-v2.5";
	const apiKey = readApiKey(options.apiKey);
	const baseURL = options.baseURL ?? ZEN_BASE_URL;
	const sessionId = options.sessionId ?? createSessionId();
	const transport = options.transport ?? zenTransport(model, apiKey, baseURL, sessionId);

	const calls: { prompt: string; usage?: TokenUsage }[] = [];
	return {
		sessionId,
		modelName: model,
		calls,
		async generate(prompt: string): Promise<string> {
			const response = await transport({ prompt, sessionId });
			calls.push({ prompt, ...(response.usage === undefined ? {} : { usage: response.usage }) });
			return response.text;
		},
	};
}
