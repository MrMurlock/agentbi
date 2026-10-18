# Run visibility: registry, state + reattach endpoints, stall notice, UI reconnect and time deltas

- Status: Ready

## Outcome

A run's visibility decouples from its SSE connection. Frames flow first into an
in-memory per-run registry (bounded ring buffer), and every consumer — the original
POST stream, a reattaching browser after reload, a second tab — attaches to that
buffer. The browser can query a run's status and reattach mid-run losing nothing,
shows a status pill (working / reconnecting / slow / completed / failed), and the
activity list displays time deltas between consecutive events. A slow-but-alive run
says exactly "Esta tardando mas de lo esperado" and is never an error. A second POST
on an active run is refused with 409 instead of silently starting a second graph run.

Decoupling is structural: the run pipeline no longer knows its consumer. The run keeps
executing server-side after a client drop (existing by-design behavior), and a leaked
consumer must not break the run.

Accepted loss (explicit): the registry is in-memory single-process; a server restart
loses all registry/buffer state — in-flight runs' reattach and status both 404. No
persistence is added.

## Scenarios

- Given a run executing server-side, when a client reloads and calls the reattach endpoint (with the runId the state endpoint returned and `sinceSeq = N`), it receives every buffered frame with `seq > N` in order (each with the standard SSE `id: <seq>` field), followed by live continuation, and the run's graph did NOT run a second time.
- Given a POST /runs against a session with an ACTIVE run, the response is HTTP 409 with the active runId in the body — **this guard does not exist today** (a second POST now starts a silent second graph run); it is NEW. The frontend treats 409 as "reattach instead".
- Given two concurrent consumers attached to one run, when events land, both receive them; when one aborts (client drop), the run, the buffer and the other consumer are unaffected.
- Given `GET /api/sessions/:id/run`, the response is `{ status, runId, startedAt, lastProgressAt, lastSeq, error? }` with `status ∈ {running, done, failed, slow}`; when no run exists for the session, 404 (`{ error }`).
- Given an active run whose `now − lastProgressAt > stallTimeout` (conf-tunable, default 5 min), the run status becomes `slow` (NON-terminal), consumers receive a `run.slow` notice frame, a stderr log line is written, and the run is NOT failed, NOT killed. When progress resumes, status returns to `running` (and a `run.resumed` frame is delivered). Equivalence, on purpose: one long LLM call between supersteps WILL flip the run to `slow` and hold there — that IS the user's intent (a visible non-terminal notice), not an accident.
- Given `touch(answer)` on terminal, it fires EXACTLY ONCE on `run.done` from the registry-owned driver's terminal bookkeeping — regardless of consumer count, zero consumers included. The route-level touch moves out of the consumer pump; `runs.test.ts`'s two touch tests repin: "run.done → touch(answer) BEFORE close…" now runs against the driver-owned path (a throwing touch still closes cleanly), and "run.done → the ROUTE touches with the ANSWER…" repins to the registry/terminal owner.
- Given the reattach route when actually served, it zeroes Bun's idle timer: `server.timeout(req, 0)` — the same load-bearing serve-level step the POST route documents (runs.ts:159–161 header) — pinned by a test; without it Bun reaps the stream mid-reattach.
- Given the browser on stream EOF/silence, it consults the state endpoint and reattaches from its last seen `seq` with backoff; the pill shows "reconnecting" during attempts and `slow` while `status === "slow"` (display string "Esta tardando mas de lo esperado" lives in the frontend).
- Given a detected seq GAP in the stream (ring drop-oldest overwrite), the frontend does NOT treat the stream as dead: it resyncs via the state endpoint (`lastSeq`) and, at these event rates, the gap itself is unreachable in practice.
- Given TWO consecutive activity rows, the second renders `+Ns` relative to the previous row, and group headers render total elapsed time — computed from frame seq/arrival data inside the existing grouped activity components.
- Given a session selected in the UI whose server-side run is still active, the frontend consults the state endpoint on SELECT (not just on stream death) and reattaches when `status` is `running`|`slow` — the reload path needs no dying stream.

## Constraints

- Transport stays POST + SSE. Frame envelope contract is untouched: `RunEventFields` (runId, seq, threadId) and the terminal discipline (`run.done` | `run.failed`, exactly one). The frame type set grows exactly by `run.slow` + `run.resumed`, stamped through the same enqueue path as every other frame.
- **Seq ownership: the REGISTRY's enqueue point is the ONE stamper.** `run-stream.ts`'s local seq counter and the "stamped at emit" claim go away; the producer yields per-run monotonic drafts (`RunEventDraft`) and the record stamps `seq` on enqueue. `run.slow`/`run.resumed` enter through the same enqueue — one counter, no second stamp site.
- Cursors are namespaced by run: the reattach route requires `runId` (the state endpoint returns it); a cursor/runId mismatch → 409. Registry records: a new POST supersedes — only the LATEST record per session survives; terminal records are TTL-pruned (default 1 h) on a registry timer.
- Heartbeats: ownership moves to per-CONSUMER pumps — one interval per attached connection, installed at attach and REINSTALLED across the replay→live handoff; the buffer/registry knows nothing about heartbeats, and a run with zero attached consumers needs none. Compatible with the frontend client's any-bytes 45 s idle clock.
- Watchdog: ONE timer, 60 s cadence, scans the registry's active runs; `slowTimeout` in conf (`run:` section), default 5 min. `slow` → notice + stderr log; progress resumes → `running` + `run.resumed`. NEVER emits `run.failed`, never aborts, and its interval is CLEARED in serve.ts's graceful-stop path (the `stop()` at serve.ts:144–147 alongside `server.stop(true)`).
- Progress: a small progress-hook interface declared in the AGENTS layer (no server→agents inversion), injected into the run stream's pump; `lastProgressAt` bumps on every observed chunk AND every enqueued frame.
- The registry owns ONE eager driver promise over the producer generator. `runEventStream`'s existing catch lanes mean it cannot reject; the driver promise is `void`-observed safely: its rejection is structurally impossible, and its COMPLETION is what the registry observes for terminal bookkeeping (status done/failed + lastError). — replacing the inaccurate "never `void` a promise" phrasing: the driver's rejection-freedom is a property of `runEventStream`'s lanes, and the registry asserts it with a test rather than by guard code.
- Backpressure policy (picked): **the run never blocks on consumers.** Ring cap ~1000 serialized frames; on overflow, drop the OLDEST frame but keep advancing `seq` (consumers stay resumable; gap → frontend resync via state endpoint, scenario above).
- Touch on terminal from the driver, not the consumer (scenarios above). Terminal records stay until TTL so a reload right after completion can still call the state endpoint.
- Registry: in-memory, single process, no persistence; keyed by sessionId — one ACTIVE run per session, enforced by the new 409.

## Delivery slices

1. **Registry + driver + producer hookup** — add the in-memory run registry (record + bounded ring buffer of serialized frames, drop-oldest-with-seq-gap, seq stamping at enqueue from drafts, TTL pruning; the eager driver promise over the generator with terminal bookkeeping incl. touch-once-on-done); the run pipeline feeds drafts into the record and bumps `lastProgressAt` per observed chunk and per enqueued frame via the agents-layer progress hook; the POST route becomes a registry ATTACHER (consumer pump owns its heartbeat). NEW 409 active-run guard on POST. — verification: `bun test src/...run-registry.test.ts` (stamp-at-enqueue/drop-oldest-with-gap/reattach-from-seq/driver-terminal/touch-once/409) + existing `run-stream.test.ts`, `runs.test.ts` green with the two touch repins.
2. **State + reattach routes** — `GET /api/sessions/:id/run` (status shape, 404 when no run, returns runId) and `GET /api/sessions/:id/run/events?runId=<id>&since=<seq>` (replay tail + live continuation, `id:` cursor field, cursor/runId mismatch → 409, detach-on-abort never touching the run, Bun `server.timeout(req, 0)` duplicated from the POST route's header). — verification: route suites (state contract; reattach replay + live handoff incl. heartbeat reinstall; two consumers; abort-survives run; idle-zero pinned).
3. **Watchdog** — registry-owned single 60 s timer; conf `run: { slowTimeoutSec }` default 300 s; slow status + `run.slow` frame + stderr line; `run.resumed` on progress; never terminal; interval cleared in serve's graceful stop. — verification: `bun test src/...run-watchdog.test.ts` (threshold, return-to-running, never-terminal) + `packages/config` suite green (75 tests) for the conf section.
4. **Frontend reconnect + pill + deltas + session-select reattach** — reconnect loop with backoff on EOF/silence; `id:` parsing + seq tracking with gap-resync (not death); 409 → reattach; status pill (working / reconnecting / slow / completed / failed) with the display string owned by the frontend; **session-select scenario: on select, consult the state endpoint and reattach if `running`/`slow` — the reload path**; time deltas (`+Ns` per row, total on group headers) in the existing grouped activity components; the closed `AgentBIApi` seam in `types.ts` extended with the new methods (runState, reattach/events) and the MOCK client implements them — the state layer uses only the seam.
   — verification: frontend tests (pill states, reconnect transitions, gap resync, missed-URL/bypass guard stays closed, time-delta rendering); served smoke of reload-reattach across a live run.

## Verification

- Profile: integration (server side plays over real fs/temp stores offline; no infra needed) + frontend component tests; final served smoke for reload-reattach across a live run.
- Evidence: registry/route/watchdog suites + packages/config's 75 + frontend suites + the full root `bun run test` staying green.
- Rationale: the new behavior spans producer, consumers and the browser; the seams are all exercisable offline except the final reattach-during-run smoke.

## Out of scope

- WebSocket transport, token/delta frame types, any envelope FIELD changes (`run.slow`/`run.resumed` are new types in the existing shape).
- Cross-process or persisted run registry; multi-run concurrency beyond one active run per session (now enforced with 409).
- Killing or restarting slow runs; retry semantics; run queueing.
- The mock API beyond implementing the two new seam methods.

## Module Map (illustrative, non-binding)

```
apps/server/src/agents/
  run-events.ts            // RunEventDraft (seq-less) + RunEvent; + { type: "run.slow" } |
                           // { type: "run.resumed" } — non-terminal new types, envelope-consistent
  run-stream.ts            // producer: yields RunEventDraft; the LOCAL seq counter and the
                           // "stamped at emit" claim are REMOVED — the record stamps on enqueue;
                           // accepts an injected progress hook (interface declared HERE, agents-
                           // layer-owned) and bumps lastProgressAt per observed chunk + per frame
  runEventStream           // unchanged lane contract: catch lanes make the driver promise
                           // rejection-free; completion observed by the registry

apps/server/src/server/
  run-registry.ts          // NEW: the per-process registry. Owns: per-record bounded ring buffer of
                           // SERIALIZED frames; RunRecord { sessionId, runId, status, startedAt,
                           // lastProgressAt, lastSeq, error? }; ONE eager driver promise (void-observed
                           // safely, rejection structurally impossible, completion → terminal
                           // bookkeeping: status done/failed + lastError + touch(answer) ONCE on
                           // run.done); seq stamping at enqueue (draft → stamped frame, the ONE stamper);
                           // drop-oldest with monotonic seq advance; only the LATEST record per session
                           // survives a new POST; terminal records TTL-pruned (default 1h) on a registry
                           // timer; cursor replay (runId + seq → iterator); watcher/attach(); lookup().
                           // Heartbeat-agnostic: never touches streams.
  run-watchdog.ts          // NEW: one 60 s interval over the registry's active runs;
                           // now − lastProgressAt > slowTimeout ⇒ "slow" + run.slow frame + stderr;
                           // progress ⇒ "running" + run.resumed. NEVER terminal/abort. Interval
                           // cleared in serve.ts's graceful-stop path (beside server.stop(true)).
  routes/runs.ts           // POST /runs → "start a run"; NEW 409 guard on an active run (active
                           // runId in body) — the guard does NOT exist today; then registry attach:
                           // the consumer pump attaches to the record's buffer, OWNS its own
                           // heartbeat interval (raw `: ping` on the connection), cleared on abort/
                           // terminal; replay→live handoff keeps ONE interval.
                           // GET /runs/events?runId=&since= → reattach: 404 unknown session/no run;
                           // 409 cursor/runId mismatch; replay seq > since from the buffer + live
                           // continuation; ALSO zeroes Bun idle: server.timeout(req, 0) (runs.ts
                           // :159–161's load-bearing serve-level step); onAbort detaches the
                           // consumer only. NEVER starts a graph run.
  routes/runs-state.ts     // GET /api/sessions/:id/run →
                           // 200 { status: "running"|"done"|"failed"|"slow", runId, startedAt,
                           //        lastProgressAt, lastSeq, error? } | 404 { error }
  app.ts                   // ServerDeps: registry + watchdog injected next to source/sessions
  __tests__/runs.test.ts   // the two touch tests repin onto the driver-owned terminal touch;
                           // reattach + state + 409 contracts; idle-zero pin

apps/server/src/conf (packages/config conf schema)   // run: { slowTimeoutSec?: number } (default 300) — packages/config suite (75) green

apps/frontend/src/lib/api/
  types.ts                 // AgentBIApi seam: + runState(sessionId), + runEvents(sessionId, runId, since)
  mock/mock-api.ts         // the mock client implements both (seam stays closed: no index.ts
                           // URL-builder bypass for state-layer code)
  sse.ts                   // parse the standard `id:` field per frame → lastSeenSeq; gap detection
apps/frontend/src/lib/state/chat.svelte.ts   // reconnect loop (EOF/silence → GET state → reattach
                                             // with backoff); 409 → reattach path; SESSION-SELECT:
                                             // on select consult state, reattach if running|slow (the
                                             // reload path); gap → resync via state, never "dead";
                                             // pill state machine: working | reconnecting | slow |
                                             // completed | failed — display strings live HERE
apps/frontend/src/lib/components/ (existing grouped activity components)
                           // time deltas: +Ns per row relative to previous event, total elapsed on
                           // group headers; data source = seq + arrival clock, no server change
```

Risks to flag in implementation:

- **Fan-out rewire touches `run-stream.ts` / `run-events.ts` / `runs.test.ts`** — the three suites with dense contracts (terminal discipline, [tool-fail] lane, drop behavior, touch ownership). The seq-stamp migration is the widest delta: every seq assertion in `run-stream.test.ts` now asserts on the registry-side stamp.
- **SSE `id:` field vs the frontend parser** — the standard parser consumes `id:`; the current hand-rolled parser ignores it. Adding `id:` must not collide with the existing `event:`/`data:` split; test the hand-rolled parser, not only the happy path, including gap handling.
- **Heartbeat ownership** — one interval per attached consumer-pump, installed at attach and reinstalled across the replay→live handoff; a run with zero attached consumers emits none (correct: nothing idles to be reaped). Missed cleanup or a double-interval across the handoff is the wedge risk, tested explicitly.
- **409 guard protects the registry, not just UX** — without it a second POST silently overwrites the record and the old graph's bookkeeping (including its once-only touch) is lost; the guard test is a registry-invariant test, not cosmetic.
- **Accepted loss recap**: server restart loses run registry, buffers, in-flight runs; reattach/status 404 post-restart. The client reconnect fails over to terminal state from the checkpointer-backed thread (answer already durable), not from the registry.
