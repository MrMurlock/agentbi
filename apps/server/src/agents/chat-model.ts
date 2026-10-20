/**
 * The role→model identity, and the one provider→class map in the repository.
 *
 * **Construction only, and deliberately no more.** The orchestrator and the tool surface have
 * long since arrived (S3/S2) and now build at startup — the orchestrator, the subagents
 * and, since the redactor, the reportWriter: THREE roles construct from these two functions
 * in `main.ts`. What this file owns is the decision they would otherwise make silently:
 * there is exactly **one** place where a provider string becomes a chat-model class, and one
 * place where a conf section
 * without credentials becomes a usable client.
 *
 * **Fail-loud placement.** `roleModel` throws on an unreadable conf, and
 * `envKey` throws on a missing key, at construction — never lazily inside an
 * invoke. A missing identity is an authoring error the operator fixes in
 * `conf.yaml`; a missing credential is an environment error named by the key.
 * Neither is a default to be filled in here: there is no in-code provider
 * fallback anywhere, by design.
 *
 * The model ids themselves live in the required `llm:` section of `conf.yaml`
 * (see `packages/config`), so a conf edit re-routes a role with no code change.
 * The API keys stay in `.env`, where they already are.
 */

import { ChatGoogle } from "@langchain/google";
import { ChatOllama } from "@langchain/ollama";
import { ChatOpenAI } from "@langchain/openai";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { ConfDefinition } from "config";
import { createSessionId, ZEN_BASE_URL } from "kpi-generator";

/**
 * The roles a conf's `llm:` section names. The keys are the section's own: a
 * schema-guaranteed object, so every role is present and an absent role is an
 * authoring error the schema catches, never a default this file makes up.
 */
export type ChatRole = keyof ConfDefinition["llm"];

/** One role's identity: the provider to construct and the model to name. */
export type RoleModelConf = ConfDefinition["llm"][ChatRole];

/**
 * The OPTIONAL per-role completion bound (`llm.<role>.maxTokens`), threaded
 * into the provider options under each transport's OWN spelling: ChatOpenAI
 * takes `maxTokens`, ChatGoogle takes `maxOutputTokens`, ChatOllama takes
 * `numPredict` — the one conf number, mapped once here, nowhere else.
 */
function providerMaxTokens(rc: RoleModelConf): { maxTokens: number } | { maxOutputTokens: number } | { numPredict: number } | Record<string, never> {
	return rc.maxTokens === undefined
		? {}
		: rc.provider === "zen"
			? { maxTokens: rc.maxTokens }
			: rc.provider === "google"
				? { maxOutputTokens: rc.maxTokens }
				: { numPredict: rc.maxTokens };
}

/**
 * The conf's identity for one role — or the throw that says why there is none.
 *
 * `conf === null` is the shape `ConfigLoader.getConf()` reports for a root with
 * no `conf.yaml`, and this file's only job with it is to say so plainly: the
 * caller knows the root, and the message points at the required section, so the
 * failure is an authoring instruction rather than a bare null.
 */
export function roleModel(conf: ConfDefinition | null, role: ChatRole): RoleModelConf {
	if (conf === null) {
		throw new Error(
			`conf.yaml is not readable at the config root (the location confRoot names), so role '${role}' has no model identity. ` +
				"Author it with the required llm: section (orchestrator, subagents, kpiGenerator, reportWriter); " +
				"see docs/CONTEXT.md.",
		);
	}
	return conf.llm[role];
}

/**
 * A credential, straight from the environment.
 *
 * Empty counts as missing — `.example_env` ships keys as `KEY=""`, so an empty
 * string is what "not configured" looks like in this repository. The key is
 * named in the throw, because the fix is precisely one entry in `.env` and a
 * generic "credentials missing" would make the operator guess which one.
 */
function envKey(key: string): string {
	const value = process.env[key];
	if (value === undefined || value.trim() === "") {
		throw new Error(`${key} is not set: provider credentials live in .env, never in conf.yaml.`);
	}
	return value;
}

/**
 * The provider→class map — the ONLY one in this repository.
 *
 * Constructing a chat client touches no network: every one of these transports
 * calls out lazily, on the first invoke, so construction is safe to do early and
 * an unreachable provider fails on use, which is exactly the posture a paid run
 * wants from an identity it has not been asked to spend yet.
 *
 * `zen` is an OpenAI-compatible endpoint: the one transport
 * `packages/kpi-generator` already speaks, reached through the same constant, so
 * base URL and key handling cannot drift between the generator and the agent
 * layer.
 */

/** One session per client, mirroring `packages/kpi-generator/src/llm.ts` ("one client is one run"). */
export function zenUserAgent(): string {
	return "my-sql-agent/0.1";
}

/**
 * The provider→class map — the ONLY one in this repository.
 */
export function createChatModel(rc: RoleModelConf): BaseChatModel {
	switch (rc.provider) {
		case "zen":
			// Mirrors packages/kpi-generator/src/llm.ts's zenTransport verbatim — the
			// one transport the Zen endpoint accepts (headers + streamUsage excluded;
			// that map's working precedent). ZEN_USER_AGENT stays duplicated locally:
			// the kpi-generator barrel's export list does not carry it, and widening
			// that surface is the package's own decision.
			return new ChatOpenAI({
				model: rc.model,
				temperature: 0,
				apiKey: envKey("OPENCODE_API_KEY"),
				configuration: {
					baseURL: ZEN_BASE_URL,
					defaultHeaders: {
						"User-Agent": zenUserAgent(),
						"x-opencode-session": createSessionId(),
					},
				},
				streamUsage: false,
				...providerMaxTokens(rc),
			});
		case "google":
			return new ChatGoogle({ model: rc.model, apiKey: envKey("GOOGLE_API_KEY"), ...providerMaxTokens(rc) });
		case "ollama":
			// No key: Ollama is self-hosted. Its availability is an infra question the
			// compose stack answers, answered lazily like every other transport here.
			return new ChatOllama({ model: rc.model, ...providerMaxTokens(rc) });
	}
}
