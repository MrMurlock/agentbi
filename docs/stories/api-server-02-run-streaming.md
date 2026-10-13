# An agent run streams typed, transport-agnostic events

- Status: Ready (design challenge resolved — v3 call shape corrected, seq aligned, drop-safety fact recorded). Supersedes the deleted first-draft `api-server-01-run-streaming.md`.

## Outcome

An ask produces not only the final answer but a small ordered series of typed events — message deltas, reasoning deltas (if the provider surfaces them), tool activity, subagent activity — and the stream is transport-agnostic: nothing under `src/agents/` names SSE, HTTP, or Bun-serve. The REPL keeps today's behavior byte-for-byte: it consumes `ask()`, and `ask()` is rebuilt ON TOP of the new `streamRun()` sibling so the two contracts cannot drift (one paid graph run per ask, whichever entry). The SSE transport and its endpoints are card 4's; this card delivers the public envelope card 4 serializes.

Who can observe it: a developer iterating the run stream with the scripted-model offline suite plus one live probe; the REPL/`--ask` user via `bun run start -- --cli`, who verifies nothing visibly changed.

## Scenarios

1. Given a runtime built on scripted `BaseChatModel` fakes (the existing `agent-runtime.test.ts` pattern), when a run streams, then events arrive as one ordered series per run: `run.start` first, then any mix of `message.delta` / `reasoning.delta` / `tool.start` / `tool.end` / `subagent.start` / `subagent.end`, then exactly one terminal — `run.done` (its `answer` equals what `ask()` returns) or `run.failed`. Every event carries `threadId`, a monotonic `seq`, and nothing beyond its own fields.
2. Given a run with one delegation to a domain subagent, when the subagent starts and finishes, then `subagent.start` / `subagent.end` name it (`domain-<id>` / `redactor`), and its tool activity arrives as `tool.*` events whose `emitter` scopes attribution — the frontend never needs a second channel.
3. Given a provider that streams a `reasoning` field (zen mimo-v2.5, verified live at the raw HTTP level), when that surface survives the LangChain mapping, then `reasoning.delta` events carry it; given a provider that never surfaces reasoning, the stream is complete and correct with zero reasoning events — absence is graceful, never an error. The develop-time probe's result (survives / proven-absent) is RECORDED in this card's completion note, never invented here.
4. Given the REPL and `--ask` flows, when any question runs, then stdout/stderr behavior, exit codes and answers are unchanged (the existing `repl.test.ts` holds as-is — the REPL consumes `ask()` only, and no event reaches any console channel).
5. Given `ask()`, when called, then it returns exactly the string `run.done.answer` carries — reconstructed by consuming the stream, NOT a second invoke.
6. Given a caller that simply drops the stream (stops iterating), when the run continues, then the underlying graph run is unaffected by that callback choice — the run finishes server-side no matter what (card 4's client-drop story rests on exactly this, and no signal, timer or cancel wiring exists to betray it). Verified STRUCTURALLY (design challenge): `createGraphRunStream` eagerly pumps the graph to completion regardless of consumer iteration; errors surface through the stream's own failure lane (`mux.fail`), never as a stall — a dropped consumer cannot wedge a run.
7. Given the checkpointer seam, when `streamRun` runs, the old `ask()` invocation path is replaced by `await agent.streamEvents(input, { version: "v3", configurable: { thread_id } })` — the thread continuity the REPL owns keeps working byte-for-byte (`agent-runtime.test.ts`'s thread-continuity case).

## Constraints

- deepagents 1.14.2 pinned: the app consumes the **v3** `DeepAgentRunStream` — obtained ONLY through an awaited `agent.streamEvents(input, { version: "v3", configurable: { thread_id } })` (the keystone shape: the v3 opt-in exists on `streamEvents` alone; the d.ts declares `streamEvents(state, config & { version: "v3" }) → Promise<DeepAgentRunStream>`, while `ReactAgent.stream` has no `version` key and returns the legacy state-chunk stream — hence the await: the run stream arrives as a Promise). `@experimental` in its own d.ts. The translation lives in ONE module — the single point holding the experimental-API risk; a deepagents version bump is a change to that module only. Accepted loss: per-subagent message token deltas are deliberately NOT forwarded (root deltas + subagent start/end + tool activity only — locked decision); `run.output` resolving to the invoke state is what preserves the `ask` contract.
- **NO AbortSignal anywhere in this card** (locked): no `signal` option, no `run.failed.reason: "aborted"`, no cancellation plumbing. Dropped consumers do not abort runs (scenario 6).
- The envelope is transport-agnostic and plain-data: discriminated union, no LangChain message types leaking. **Owner decided: `src/agents/`** — the projection translation is deepagents/LangChain knowledge, and card 4's `src/server/` must be able to serialize events without importing a single LangChain symbol.
- Gate G2 holds (no test reaches `src/main.ts`); G1/G3/G4 subjects untouched — the checkpointer is still constructed in `createAgentRuntime` exactly where it is today (card 3 moves it).
- Bun untouched; pg/Prisma untouched (card 3).
- Card-order dependency: card 1 changes tools/prompts, this card changes only the run face — the two are disjoint seams in the same files; implement 1 → 2 in that order.
- Out of scope: SSE/HTTP, Prisma Session, PostgresSaver, auth, the card-1 tool fixes, frontend, WS, replay/reconnect.

## Delivery slices

1. **`streamRun()` + the typed envelope; REPL and `ask()` behavior unchanged externally** (`ask()` internally rebuilt over the stream) — verification: new `agents/__tests__/run-stream.test.ts` over scripted fakes asserting scenarios 1, 2, 5, 7; full `bun --filter=server run test` green.
2. **Reasoning deltas from real projections; develop-time live probe over zen (mimo-v2.5)** — verification: offline absent-provider case (scenario 3, graceful side) + the recorded live probe result; if the probe shows `reasoning` does not survive the LangChain mapping, the channel ships as proven-absent and that finding is written here — design never depends on it either way.

## Verification

- Profile: **local-real**, with a **manual-observable** probe for slice 2.
- Evidence: `bun --filter=server run test` (new run-stream suite over scripted `BaseChatModel` fakes — the repo's established offline runtime seam, no network, no infra); the live probe covers the one thing fakes cannot model: the provider's raw `reasoning` field. The REPL-safety scenario rides the untouched `repl.test.ts` (fake runtime asks via `ask()` only — signature unchanged).
- Rationale: the risk is the projection→envelope translation over a real deepagents v3 stream — fakes at the model boundary exercise the real translator and the real graph locally, while the live probe observes the provider-side surface. A full HTTP harness would test card 4's subject, not this card's.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Typed run-event envelope | `src/agents/run-events.ts` (new) | `RunEvent` discriminated union + union-coverage types; no serialization | none | pure suite on the union's shape |
| v3 projection → envelope translation — delta diffing, subagent fan-in, seq, terminal guarantee | `src/agents/run-stream.ts` (new) | consumes `DeepAgentRunStream`, yields `AsyncIterable<RunEvent>` | deepagents v3 types, run-events | run-stream suite (scripted fakes) |
| Runtime face: `streamRun` sibling; `ask()` rebuilt over it | `src/agents/agent-runtime.ts` | `AgentRuntime.streamRun(prompt, threadId?): AsyncIterable<RunEvent>`; `ask()` = consume + return `run.done.answer` | run-stream | agent-runtime + repl suites |
| Card 4 consumption seam | (for card 4) | card 4 imports `RunEvent` + `streamRun` ONLY — never deepagents types | — | card 4's own suites |

### Illustrative shape

```ts
// src/agents/run-events.ts — transport-agnostic, consumer-free
export type RunEvent =
  | { type: "run.start";      runId: string; seq: number; threadId: string }
  | { type: "message.delta";  runId: string; seq: number; threadId: string; messageId: string; text: string }
  | { type: "reasoning.delta";runId: string; seq: number; threadId: string; messageId: string; text: string }
  | { type: "tool.start";     runId: string; seq: number; threadId: string; callId: string; name: string; emitter: string; input?: unknown }
  | { type: "tool.end";       runId: string; seq: number; threadId: string; callId: string; emitter: string; status: "ok" | "error"; output?: unknown }
  | { type: "subagent.start"; runId: string; seq: number; threadId: string; name: string }
  | { type: "subagent.end";   runId: string; seq: number; threadId: string; name: string; status: "ok" | "error" }
  | { type: "run.done";       runId: string; seq: number; threadId: string; answer: string }
  | { type: "run.failed";     runId: string; seq: number; threadId: string; error: string };
// EVERY event carries runId + monotonic seq + threadId — start and terminals included (scenario 1's spelling)
// emitter: "root" | subagent name ("domain-<id>" | "redactor")

// src/agents/agent-runtime.ts — the face grows, nothing shrinks
export interface AgentRuntime {
  ask(prompt: string, threadId?: string): Promise<string>;          // signature unchanged
  streamRun(prompt: string, threadId?: string): AsyncIterable<RunEvent>;  // NEW
  listDomains(): Promise<...>;  listKpis(domainId?: string): Promise<string>;  // unchanged, REPL-only
}
```

### Design constraints

- Coordination hidden from callers: delta diffing, subagent fan-in, the seq counter and the exactly-one-terminal guarantee all live inside `run-stream.ts`; consumers only iterate.
- Responsibilities deliberately separated: envelope typing (changes with the frontend's shape) vs. projection translation (changes when deepagents' experimental stream API does) vs. the runtime face (changes when the ask contract does). The REPL is the seam's proof: it was a consumer of the envelope's absence before any transport existed.
- Public surface justified by: `streamRun` is the ONE caller-visible addition; LangChain message types stay inside `run-stream.ts`.
- Existing capabilities evaluated: deepagents v3 `run.messages` / `run.toolCalls` / `run.subagents` / `run.output` used as-is (no re-implementation); legacy v1/v2 flat stream events evaluated and rejected (below); langgraph's standard thread_id config reused (no custom identity).

### Alternatives considered

- **v1/v2 legacy flat `streamEvents`** (not experimental, no bump risk): loses live subagent handles — subagent attribution would rest entirely on `metadata` correlation — and has no structured reasoning accessor. Judged insufficient for the locked event list; v3 wins despite `@experimental`, with its risk quarantined in exactly one module.
- **Emit LangChain message objects directly** (zero translation): couples every consumer to LangChain internals and forces the frontend to re-derive deltas — judged worse than the small envelope.
- **`ask()` re-implemented as an independent plain invoke beside the stream**: the exact drift scenario 5 forbids; ask() consumes the stream instead (one graph run, either entry).
- **AbortSignal option** (previous draft had it): removed per locked decision — client-drop-does-not-abort means no cancellation plumbing exists to model; adding it later would only ever add an options field.

## Completion note (2026-10-13)

Delivered as slices 1 + 2, then review-hardened. Evidence: `bun --filter=server run test` 265 pass / 0 fail across 22 files, `bun run check-types` 4/4 packages; the empirical probe (driving a real domain subagent whose `get_kpi` throws on an unknown id through `streamRun`) showed the error lane holds end-to-end.

**Live probe (zen mimo-v2.5, recorded finding):** the provider's reasoning SURVIVES the LangChain mapping — it arrives as standard `reasoning` content blocks (→ `reasoning.delta` events with the text deltas' message id), with `additional_kwargs` empty; the legacy `.stream()` does NOT show the surface. `reasoning.delta` ships live, with graceful absence (zero events) for providers that never surface it — matching scenario 3 either way.

**Review fixes that landed with the completion:**

- **Tool-error lane (high):** langchain's tool-call transformer settles an errored call on BOTH promise lanes — `status` resolves `"error"` AND `output` rejects (even when the graph itself recovers via the ToolNode's error ToolMessage). The translation now observes the output lane unconditionally the moment the handle exists; the previously unobserved rejection escaped as an unhandled process rejection (Bun forced exit 1, dumping a langchain stack mid-run). Permanent test: throwing tool → errored `tool.end` at its emitter, exactly one `run.failed`, zero `unhandledRejection` events, channel silence.
- **Failed stream open (low):** `await agent.streamEvents(...)` failing no longer escapes as an iterator throw with zero events — the open is guarded and the envelope always carries the outcome (`run.start` → `run.failed`); permanent test included.

**Deviations that stuck:** `lastAiText` moved to `run-stream.ts` (the answer-extraction rides the stream's terminal; the agent-runtime suite re-imports it from there), and `streamRun` is optional AT THE TYPE LEVEL ONLY (`AgentRuntime.streamRun?`) — required so the untouchable `repl.test.ts` fake stays type-clean; every runtime this layer builds carries the face. Card 4 must reconcile the optionality: it consumes `streamRun` only, so transport code needs a non-null assertion or a runtime check naming the runtime as its seam.
