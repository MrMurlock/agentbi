# The server process is the API + SSE backend, auth-gated, server-first by default

- Status: Ready (design challenge resolved — verbs corrected to the real surface, session-touch ownership specified, heartbeat capability claim corrected)

## Outcome

`bun run start` (no flags) serves the API: authenticated REST for sessions (LLM auto-titled) and their messages, one SSE stream per run with live events (deltas, reasoning-if-surfaced, tool/subagent activity), reports list/read, and plot SVG serving — the agent usable from a future SvelteKit frontend without catalog/tools/KPI/domain exposure (locked decision). `bun run start -- --cli` is the REPL (`--ask` still works); REPL-only commands (`/domains`, `/kpis`) never get endpoints, and the server module is REPL-clean. Single static bearer token from `.env` (`AGENTBI_API_TOKEN`, root + apps/server, existing two-file convention).

Who can observe it: any HTTP client (curl in the suite/probe; the future frontend), plus the CLI user unaffected; and the thesis user for a first end-to-end streaming run against a real model — including a proper SSE close even on failure.

## Scenarios

1. Given `AGENTBI_API_TOKEN` unset/empty at boot, the boot **fails naming the key** (chat-model's pattern); given it set, when `/api/*` is requested without a valid `Authorization: Bearer`, the answer is 401; with it, requests proceed (the fetch-streaming client keeps the Authorization header — the frontend consumes SSE via `fetch` + stream parsing, NOT native `EventSource`, which cannot set headers; the in-card probe verifies the server side).
2. Given `POST /api/sessions/:id/runs {"prompt": "..."}` with a valid token, when the run executes, then the response is `text/event-stream` and its events are card 2's `RunEvent`s in order, ending with exactly one `run.done` carrying the session id as its thread id — or one `run.failed` followed by an immediate stream close (noticeable failure, never a stuck-open stream).
3. Given a run that produces no event long enough to hit Bun's idle-timeout class, when the stream idles, then heartbeat comment lines (`: ping`) keep it alive — explicit heartbeat discipline handles the serve-level idle timeout, so no quiet stream is ever reaped mid-run.
4. Given the HTTP client drops the connection mid-run, when the run continues, then it finishes server-side and its state lands in the checkpointer — no AbortSignal exists (card 2), the run is never aborted; the next `GET /api/sessions/:id/messages` returns the completed answer.
5. Given the session surface with a valid token — `POST /api/sessions` (body `{"id": "<thread_id>"}`: the CLIENT supplies the id, which is by definition the thread_id run routes address; a duplicate id → 409), `GET /api/sessions`, `GET /api/sessions/:id`, `GET /api/sessions/:id/messages` (read-only; no DELETE in v1) — then the card 3 SessionStore rows are returned (id/title/lastMessage/timestamps) and messages come back in the honest `{role, content}` shape; unknown session id → 404 on every per-id route (including the run route, scenario 9).
6. Given the first run on a session with no title, when its first user message arrives, then ONE tiny LLM call (conf `llm.subagents` role) titles it and the Session row's title is set — no new conf role, no new key, no catalog exposure.
7. Given `GET /api/reports` / `GET /api/reports/:name(.md)` / `GET /api/plots/:id.svg`, then existing reports and plot SVGs are served from the injected dirs with path safety: names validated against the same naming conventions the tool side (`report-tools.ts`) writes under; `..`/absolute/unknown → 404 by name, never a traversal read.
8. Given `bun run start` vs `bun run start -- --cli`, then each path serves its consumer — and every boot log line (`Metric layer root:`, `Serving N KPI(s)`, the budget lines) goes to **stderr**, so stdout carries only what a pipe or a stream consumer asked for.
9. Given a run finishing, when its terminal event arrives, then the RUN ROUTE — not the runtime — touches the session: on `run.done`, `lastMessage` is set to the run's ASSISTANT ANSWER text and `updatedAt` refreshes (the prompt was never stored there); on `run.failed`, the row is untouched. `POST /api/sessions/:id/runs` against an unknown id → 404: sessions exist only via `POST /api/sessions`, and the run's session must exist before the run starts.

## Constraints

- **Transport decided: core hono over `Bun.serve`** (`Bun.serve({ fetch: app.fetch })`) — `bearerAuth` and `streamSSE` helpers are hono-core, so `@hono/bun` stays unneeded (it exists for serveStatic/WS bubbling, neither in v1). hono + `@hono/zod-validator` installed, zero imports today — this card makes both live.
- **Heartbeat discipline**: hono 4.13.13's `SSEStreamingApi` has NO `writeComment`/heartbeat vocabulary — the heartbeat comment rides the inherited RAW `stream.write(": ping\n\n")` inside the run route's writer, every ~15 s, plus `server.timeout(req, 0)` on the SSE request (kill the idle timer for streams); verified against a slow fake runtime (scenario 3). No general timeout config change.
- **Client drop**: nothing kills the run — the stream consumer just stops; run state lands in the checkpointer (card 2), reachable on the next fetch (locked decision). No reconnect/replay: a dropped stream is lost events, acknowledged and designed-for.
- **Env key**: `AGENTBI_API_TOKEN` read via the same two-file `.env` convention; empty string is "not configured"; boot fails naming the key.
- **Card 2 public surface, invoked with no transport knowledge in `src/agents/`**: `src/server/` imports `streamRun`, `RunEvent`, `SessionStore`, `readThreadMessages` — never deepagents, never LangChain message types.
- **Files**: reports list/read and plots svg are app-side file serving reusing each dir's naming system (`report-tools`' composition); NOT serveStatic (dirs are conf-overridable, the handler takes paths).
- **Boot log discipline**: the boot-module's `console.log` lines move to stderr (`boot.ts` stdout sites) — stdout must not print between SSE frames in a piped/proxied future; stderr is the app's narration channel (interactive terminal shows both — an operator's live behavior is visually identical).
- **main.ts becomes server-default**: composition stays module-top-level (no entry guard added — G1's discipline persists), then the new branch: `--cli` → REPL as today; default → serve. `main.ts` stays test-unreachable (G2): everything testable lives under `src/server/`, injected with a fake runtime.
- **Titling model decided: conf `llm.subagents` role** via the existing `chat-model` factory — cheap-model semantics assigned to the subagent tier; three roles stay three roles; zero new surface (no new conf section, no new key).
- Out of scope (whole initiative): the web app, WS, reconnect/replay, multi-user, S3, report/plot deletion lifecycle, rate limiting, CORS (the future frontend ships its own integration slice; noted for the next card), catalog/tools/KPI/domains REST, nativeSql, PROJECT.md.

## Delivery slices

1. **Auth'd REST: session create/list/get + messages read-back (NO DELETE in v1 — deletion and its checkpoint cascade stay out of scope, matching card 3), server built with `src/server/` module, main still REPL-default** — verification: integration-style suite over a real hono app run through its fetch handler with a fake runtime + the card 3 integration postgres (or memory-store stubs when offline); scenarios 1, 5, 9.
2. **POST run → SSE stream: envelope serialization, heartbeat discipline, failure close, drop-safe semantics; the RUN ROUTE touches the session on `run.done` (lastMessage = the assistant answer, not the prompt; `run.failed` touches nothing)** — verification: same suite with a slow/faulty fake runtime (scenarios 2, 3, 4); `streamSSE` on the real Bun server in one live probe.
3. **Reports/plots serving + titling + main flips server-first with `--cli` REPL + stderr boot logs** — verification: suites for path safety + titling (fake LLM) + entry branch (running process smoke over compose); the live end-to-end probe with a real model completes the card. Also update the `--ask` docs-line (the one-shot inherited by `--cli`).

## Verification

- Profile: **integration** (the honest profile — HTTP semantics, SSE framing and auth are only real when the server really serves), with **manual-observable** evidence for the live-run and reasoning slices.
- Evidence: the new `src/server/__tests__/` suites drive the hono app through its `fetch` handler offline (fake runtime emitting card 2's events, in-memory session store stub where the db is not under test), against real postgres when compose is up for the persistence-shaped routes; one live probe (`bun run start` + curl with token + a real model) verifies streaming close, heartbeats, reasoning-if-present, and the Authorization-header claim.
- Rationale: SSE framing/idle interplay, bearer auth and route composition are adapter-stack behavior — fakes prove spelling, the real server proves semantics; the offline suites remain the fast discriminative layer.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Hono app: routing + middleware + serializers | `src/server/app.ts` | `buildApp(deps) → { app, ... }` — handler for tests, served by serve.ts | hono, `@hono/zod-validator`, RunEvent + streamRun + SessionStore + readThreadMessages, dirs | request-level suites (fetch handler) |
| SSE run route | `src/server/routes/runs.ts` | `POST /api/sessions/:id/runs` → streamSSE from the run event stream; raw `stream.write(": ping\n\n")` heartbeat timer + `server.timeout(req, 0)`; one terminal event, then close; touches the session on `run.done` (lastMessage = answer) | card 2's `AsyncIterable<RunEvent>` + card 3's `SessionStore.touch` | SSE framing suites over slow fakes |
| REST: sessions + messages | `src/server/routes/sessions.ts` | `POST /api/sessions` (client-supplied id; 409 on duplicate), `GET /api/sessions`, `GET /api/sessions/:id`, `GET /api/sessions/:id/messages`; NO DELETE in v1 | card 3's store + read-back | request-level suites |
| REST: reports + plots | `src/server/routes/files.ts` | `GET /api/reports[...]`, `GET /api/plots/:id.svg` — validated names, contained paths | injected report/plots dirs | path-safety unit cases |
| Session titling | `src/server/sessions/titling.ts` | `titleSession(deps, id, firstPrompt) → string | null`; model = conf `llm.subagents` via chat-model | chat-model factory | fake-LLM suite |
| Bootstrap | `src/server/serve.ts` | `startServer(deps)`: Bun.serve + port/binding + token guard (throw at boot naming the key) + stderr boot discipline | app | boot-fail unit case + live probe |
| Entry branch | `src/main.ts` | `--cli` → REPL (unchanged downward), default → startServer; boot log lines stderr from boot.ts | everything | repl suite unchanged; boot log-channel case |

### Illustrative shape

```ts
// src/server/app.ts — deps are every card's public surface, nothing deeper
export interface ServerDeps {
  runtime: AgentRuntime;          // card 2's face (streamRun only — REPL methods stay server-free)
  sessions: SessionStore;         // card 3
  readThreadMessages: (threadId: string) => Promise<{ role: "user" | "ai"; content: string }[]>; // card 3
  reportsDir: string; plotsDir: string;   // main-composed, as the tools know them
  token: string;                  // AGENTBI_API_TOKEN, read by main's composition
  titleModel: BaseLanguageModel;  // conf llm.subagents — one instance, reused per session
}

const app = new Hono();
app.use("/api/*", bearerAuth({ token: deps.token }));
app.post("/api/sessions/:id/runs", zValidator("json", RunInputSchema), (c) => {
  // streamSSE over streamRun(...): (event, data) out of ONE RunEvent each; heartbeat via the
  // RAW stream.write(": ping\n\n") every 15 s (hono 4.13.13 has no writeComment); terminal →
  // run.failed-or-run.done → final close — never an open stream; on run.done also sessions.touch(id, answer)
});
```

### Design constraints

- Coordination hidden from callers: serialization, `seq`→SSE framing, heartbeat timing, and terminal-close are the run route's private mechanics; `src/agents/` events stay plain data.
- Responsibilities deliberately separated: route body (changes with endpoint contract) vs. server composition (changes with Bun/deploy) vs. entry branch (changes only on the CLI/API split) — one reason to change each.
- Public surface justified by: `buildApp` (a hono object) and `startServer` are the card's whole export line; `deps.token` keeps auth policy at composition, not inside middleware forks.
- Existing capabilities evaluated: hono core `bearerAuth` (standard Bearer validation — no custom guard), `streamSSE` (SSE framing and typed send helpers ONLY — no heartbeat/comment vocabulary in 4.13.13; comment lines ride raw `stream.write`), `Bun.serve` `fetch` + explicit `server.timeout` (Bun's own idle-timeout control), fetch-streaming on the client (the one consumer that carries headers over SSE).

### Alternatives considered

- **`@hono/bun` adapter package**: evaluated and rejected for v1 — its Bun-specific hooks (serveStatic, websocket upgrade) are exactly what this milestone doesn't need; core-hono-over-`Bun.serve` is less surface and the same upgrade path later (server stays ready for the SvelteKit slice).
- **Native `EventSource`-compatible auth (token in query path)**: rejected — that leaks the static token into proxies/logs and splits auth posture; the fetch-streaming client contract solves it by design.
- **`POST /ask`-shape endpoint (prompt-only)**: rejected — sessions/messages iterated through the same kinds of agent interactions demand thread-shaped routing; a body-only endpoint would make every read-back route a one-off.
- **hono `streamSSE` vs. hand-rolled `ReadableStream`**: kept, with the corrected picture — the helper owns SSE framing and the typed send API but NOT heartbeats (raw `stream.write(": ping\n\n")` does those, 4.13.13 ships no comment helper); a fully custom ReadableStream would reinvent framing the helper already gets right alongside the idle/close mechanics — net loss.

## Completion note (2026-10-13)

The card is delivered; the implementing session already ran the **live probe**: `bun run start` served the API, and one end-to-end SSE transcript against a real model was captured — heartbeat `: ping` comments inside the stream, reasoning/tool/subagent events in order, exactly one terminal frame then a close, the auto-title set on the session's first prompt, `..%2F…` report requests 404ing, and a SIGINT producing a clean shutdown. Review fixes since are baked in: the traversal canary moved to the PARENT of the reports dir (a green-while-broken pin is now impossible — the canary's content is asserted never returned and its file still on disk after every vector); the bootstrap's token guard TRIMS the value and enforces hono's bearer charset (an env token outside `[A-Za-z0-9._~+/-]` now fails the boot naming `AGENTBI_API_TOKEN` and the accepted charset, instead of 401ing every request forever); the `heartbeatMs` seam got one honest route-level observation (heartbeat between frames through the real hono stream); the boot narration channel pins now cover the run's FULL log (`Serving N KPI(s)`, `Domain catalogue committed`, the Stage B summary — stderr only, never stdout); `main.ts`'s shutdown gained a reentrancy flag and a ref'd 5 s force-exit watchdog (graceful path exits 0, watchdog/second-signal exit 130); and AGENTS.md now states the post-card world (API server the default entry, stderr channels, injected checkpointer, one persistence pool, server suites, the generated-Prisma path) instead of the pre-card one. Decisions that stuck: `PORT` (env, default 3000, non-numeric/out-of-range fails naming `PORT`), the single static `AGENTBI_API_TOKEN` bearer gate, and the entry split — default serves, `--cli` REPLs with `--ask` inherited. Shutdown semantics, stated: an in-flight run dies with the process on SIGINT — that is operator-initiated interruption, accepted and owned by the operator; the client-drop decision (a dropped HTTP client does NOT stop the run — it finishes server-side in the checkpointer) is unaffected.

