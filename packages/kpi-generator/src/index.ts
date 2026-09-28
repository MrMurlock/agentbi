/**
 * `kpi-generator` — the metric layer's LLM half.
 *
 * Slice 4 landed the context builder and the offline pilot gate; slice 5 adds the
 * generation loop that writes through `ConfigLoader`. One OpenAI-compatible
 * adapter, one session per run, one context built once per run.
 */

export { buildDataContext, buildRetryContext, scopeQuery } from "./context";
export type { ContextOptions, ContextStats, DataContext, QueryScope } from "./context";
export { createCallBudget } from "./budget";
export type { CallBudget } from "./budget";
export { createSessionId, createZenClient, ZEN_BASE_URL } from "./llm";
export type { LLMClient, LLMRequest, LLMResponse, LLMTransport, TokenUsage, ZenClientOptions } from "./llm";
export { dateWindow, verificationParameters } from "./parameters";
export {
	DIALECT_NOTE,
	domainProposalPrompt,
	domainRetryPrompt,
	parseCandidates,
	parseDomainCandidates,
	proposalPrompt,
	retryPrompt,
	VOCABULARY,
} from "./prompt";
export type { DomainProposalPromptOptions, ProposalPromptOptions, Vocabulary } from "./prompt";
export { engineCause, probeCandidate } from "./probe";
export type { ProbeOutcome, ProbeVerdict } from "./probe";
export { generateKPIs } from "./generate";
export type { GenerateKPIsOptions, GenerateKPIsResult, SkipKind, SkippedKPI } from "./generate";
export { generateDomains } from "./domains";
export type { GenerateDomainsOptions, GenerateDomainsOutcome, GenerateDomainsResult } from "./domains";
