/**
 * The role→model identity and the provider map — for the behaviour they can show
 * **without any network**: identity selection, missing-conf and missing-key
 * failures, and the fact that construction alone touches no provider. An actual
 * invoke is a paid run and stays out of this suite, so the construction cases are
 * what this suite pins.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { ChatGoogle } from "@langchain/google";
import { ChatOllama } from "@langchain/ollama";
import { ChatOpenAI } from "@langchain/openai";
import type { ConfDefinition } from "config";
import { ZEN_BASE_URL } from "kpi-generator";
import { createChatModel, roleModel } from "../agents/chat-model";

/** A conf whose `llm` section routes every role somewhere plausible, so a case varies one role. */
function llm(overrides: Partial<ConfDefinition["llm"]> = {}): ConfDefinition["llm"] {
	return {
		orchestrator: { provider: "zen", model: "mimo-v2.5" },
		subagents: { provider: "zen", model: "mimo-v2.5" },
		kpiGenerator: { provider: "zen", model: "mimo-v2.5" },
		reportWriter: { provider: "zen", model: "mimo-v2.5" },
		...overrides,
	};
}

/**
 * Credentials the environment may or may not already carry (`.env` is loaded
 * automatically here), captured and restored so each case states exactly which
 * key is configured.
 */
const SENSITIVE_KEYS = ["OPENCODE_API_KEY", "GOOGLE_API_KEY"] as const;
const savedKeys: Map<string, string | undefined> = new Map();

afterEach(() => {
	for (const key of SENSITIVE_KEYS) {
		const saved = savedKeys.get(key);
		if (saved === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = saved;
		}
		savedKeys.delete(key);
	}
});

/** Drop a key for the duration of one case, whatever the ambient environment says. */
function withoutKey(key: string): void {
	savedKeys.set(key, process.env[key]);
	process.env[key] = "";
}

/** Provide a key for the duration of one case, so construction is what is proven, not the env. */
function withKey(key: string, value: string): void {
	savedKeys.set(key, process.env[key]);
	process.env[key] = value;
}

describe("roleModel — the identity", () => {
	test("returns one role's conf, verbatim, for each of the four roles", () => {
		const section = llm();
		const definition: ConfDefinition = { domains: { count: 4 }, llm: section };
		for (const role of ["orchestrator", "subagents", "kpiGenerator", "reportWriter"] as const) {
			expect(roleModel(definition, role)).toBe(section[role]);
		}
	});

	test("a null conf names the section and the roles the file must declare", () => {
		// The same null `getConf()` reports for a root with no conf.yaml: the caller
		// knows its root, so this is an authoring instruction and nothing quieter.
		const failure = () => roleModel(null, "orchestrator");
		expect(failure).toThrow(/llm: section/);
		expect(failure).toThrow(/orchestrator, subagents, kpiGenerator, reportWriter/);
	});
});

describe("createChatModel — the provider map", () => {
	test("constructs the zen client on the shared endpoint constant", () => {
		withKey("OPENCODE_API_KEY", "test-key");
		const client = createChatModel({ provider: "zen", model: "mimo-v2.5" });
		// Construction is the whole contract here: the right class for the named
		// provider, with no network call and no key read beyond the one envKey does.
		expect(client instanceof ChatOpenAI).toBe(true);
	});

	/**
	 * The live-smoke mirror: the Zen endpoint returns 400 without the headers
	 * `packages/kpi-generator/src/llm.ts` sends, so construction must carry the
	 * same shape. Asserted ON THE CONSTRUCTED MODEL (ChatOpenAI's public
	 * `clientConfig` is the observable face of `configuration`), with no network.
	 */
	test("mirrors the kpi-generator zen transport: headers, base url, call mode", () => {
		withKey("OPENCODE_API_KEY", "test-key");
		const model = createChatModel({ provider: "zen", model: "mimo-v2.5" }) as unknown as {
			clientConfig?: {
				apiKey?: unknown;
				baseURL?: string;
				defaultHeaders?: Record<string, string>;
			};
			temperature?: number;
			streamUsage?: boolean;
		};

		// baseURL reaches the SDK's configuration as passed...
		expect(model.clientConfig?.baseURL).toBe(ZEN_BASE_URL);
		// ...and both headers the working precedent sends must be present...
		expect(model.clientConfig?.defaultHeaders?.["User-Agent"]).toContain("my-sql-agent/0.1");
		// ...the session header is one session per client, not a constant.
		expect(model.clientConfig?.defaultHeaders?.["x-opencode-session"]).toBeTruthy();
		// ...and the generator's own call-time contract holds too.
		expect(model.temperature).toBe(0);
		expect(model.streamUsage).toBe(false);
	});

	test("two zen clients get distinct session ids (one session per client)", () => {
		withKey("OPENCODE_API_KEY", "test-key");
		const a = createChatModel({ provider: "zen", model: "mimo-v2.5" }) as unknown as {
			clientConfig?: { defaultHeaders?: Record<string, string> };
		};
		const b = createChatModel({ provider: "zen", model: "mimo-v2.5" }) as unknown as {
			clientConfig?: { defaultHeaders?: Record<string, string> };
		};
		expect(a.clientConfig?.defaultHeaders?.["x-opencode-session"]).not.toBe(b.clientConfig?.defaultHeaders?.["x-opencode-session"]);
	});

	test("constructs the google client when its key is present", () => {
		withKey("GOOGLE_API_KEY", "test-key");
		const client = createChatModel({ provider: "google", model: "gemini-2.5-pro" });
		expect(client instanceof ChatGoogle).toBe(true);
	});

	test("constructs the ollama client with no key at all", () => {
		withoutKey("OPENCODE_API_KEY");
		withoutKey("GOOGLE_API_KEY");
		const client = createChatModel({ provider: "ollama", model: "llama3.2" });
		expect(client instanceof ChatOllama).toBe(true);
	});

	test("a missing zen key throws at construction, naming the key and not the conf", () => {
		withoutKey("OPENCODE_API_KEY");
		expect(() => createChatModel({ provider: "zen", model: "mimo-v2.5" })).toThrow(
			/OPENCODE_API_KEY is not set/,
		);
	});

	test("a missing google key throws at construction, naming the key", () => {
		withoutKey("GOOGLE_API_KEY");
		expect(() => createChatModel({ provider: "google", model: "gemini-2.5-pro" })).toThrow(
			/GOOGLE_API_KEY is not set/,
		);
	});

	test("the key search is not fooled by whitespace: an empty key is a missing key", () => {
		savedKeys.set("OPENCODE_API_KEY", process.env.OPENCODE_API_KEY);
		process.env.OPENCODE_API_KEY = "   ";
		expect(() => createChatModel({ provider: "zen", model: "mimo-v2.5" })).toThrow(/OPENCODE_API_KEY/);
	});

	// ---- the OPTIONAL per-role maxTokens bound, threaded per transport ----

	test("a zen role's maxTokens reaches ChatOpenAI's maxTokens field", () => {
		withKey("OPENCODE_API_KEY", "test-key");
		const client = createChatModel({ provider: "zen", model: "mimo-v2.5", maxTokens: 4096 }) as unknown as {
			maxTokens?: number;
		};
		expect(client.maxTokens).toBe(4096);
	});

	test("absent maxTokens leaves the provider default untouched on every transport", () => {
		withKey("OPENCODE_API_KEY", "test-key");
		withKey("GOOGLE_API_KEY", "test-key");
		const zen = createChatModel({ provider: "zen", model: "mimo-v2.5" }) as unknown as { maxTokens?: number };
		const google = createChatModel({ provider: "google", model: "gemini-2.5-pro" }) as unknown as {
			// The instance fields the google transport reads at build request time.
			params?: { maxOutputTokens?: number };
		};
		const ollama = createChatModel({ provider: "ollama", model: "llama3.2" }) as unknown as { numPredict?: number };
		expect(zen.maxTokens).toBeUndefined();
		expect(google.params?.maxOutputTokens).toBeUndefined();
		expect(ollama.numPredict).toBeUndefined();
	});

	test("a google role's maxTokens reaches generationConfig.maxOutputTokens", () => {
		withKey("GOOGLE_API_KEY", "test-key");
		const client = createChatModel({ provider: "google", model: "gemini-2.5-pro", maxTokens: 2048 }) as unknown as {
			params?: { maxOutputTokens?: number };
		};
		expect(client.params?.maxOutputTokens).toBe(2048);
	});

	test("an ollama role's maxTokens reaches numPredict", () => {
		const client = createChatModel({ provider: "ollama", model: "llama3.2", maxTokens: 512 }) as unknown as {
			numPredict?: number;
		};
		expect(client.numPredict).toBe(512);
	});
});
