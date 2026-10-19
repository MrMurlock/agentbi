# Every run lands in durable state: Session rows and LangGraph checkpoints on Postgres

- Status: Ready (design challenge resolved — smoke-test structure pinned, setup() idempotence closed as fact, one-saver-per-process stated)

> **Superseded (2026-10-19), schema provisioning only:** the `db:push` steps
> recorded below were how this card was delivered at the time. Postgres schema
> provisioning has since moved to **Prisma migrations** — `migrate deploy`
> (`bun run db:migrate:prod`), run BEFORE first boot; `db push`/`db pull` are
> retired. The `saver.setup()` idempotence fact below is unchanged and still
> holds against a migrated database. See
> `docs/stories/persistence-prisma-migrations.md`.

## Outcome

Thread continuity survives a process restart. LangGraph state persists through `PostgresSaver` (`@langchain/langgraph-checkpoint-postgres`, installed unused today) over the `checkpointer.prisma` tables, and each API conversation gets one Prisma `Session` row — id == thread_id, optional `title`, `lastMessage`, `createdAt`/`updatedAt`; `user_id` is dropped (single user). Prisma and PostgresSaver share **one** pg `Pool` (`@prisma/adapter-pg` driver adapter). The checkpointer stops being `new MemorySaver()` hardcoded in `createAgentRuntime` and becomes an injected `AgentRuntimeDeps` member. A concurrent-writes smoke test against Bun 1.3.10 + pg — N parallel workers interleaving mixed writes (Prisma session upserts + realistic `saver.put` checkpoint payloads) on the shared pool, repeated — finds no breakage in that pattern; **a clean run is the gate keeping Bun pinned** (upgrading only if the smoke test reveals breakage, per locked decision). REPL threads keep no Session row — and run on the SAME Postgres saver (see the one-saver-per-process constraint).

Who can observe it: the developer, via integration suites against compose postgres and the smoke test; the thesis user, by restarting the server and getting the same conversation back when asking under the same thread id, and by seeing Session rows listed (card 4 exposes the list).

## Scenarios

1. Given compose postgres running, when `SessionStore.create/list/get/touch` run and the process restarts, then the rows survive: `create(id)` inserts an empty-title row; `touch(id, lastMessage)` updates `lastMessage` + `updatedAt`; `get` of an unknown id reports absence without throwing.
2. Given a session id (== thread_id) used for a run, when its "messages" (`{role, content}` list) are asked for after restart, then the thread's user/ai turns come back from the checkpoint storage (`PostgresSaver` state → honest shape below), proving the checkpointer is really Postgres, not memory.
3. Given a process restart between two asks with the same thread id, when the second ask completes, then the answer reflects the conversation so far (the `agent-runtime.test.ts` thread-continuity case, now across a restarted process with the injected Postgres checkpointer).
4. Given Prisma and PostgresSaver sharing one `Pool`, when the `smoke:pg` script runs its overlap structure — **N parallel workers, each interleaving BOTH write shapes for several repeated rounds: Prisma session upserts (same-row upsert contention included) and `saver.put`s carrying realistic checkpoint payloads (BYTEA blobs + JSONB metadata, the size and arity a real graph run serializes)** — then every write commits, verified by each worker reading back what it wrote (no version collisions, no pool exhaustion, no silent drops). This is the **concurrent-writes smoke test on Bun 1.3.10 + pg**; its honest power is "finds no breakage in this pattern on Bun 1.3.10": pass = Bun stays pinned; fail = surface to the user with the failing repro, the upgrade decision escalates.
5. Given a REPL session, when the process runs and exits, then no Session row exists for the repl thread (REPL keeps checkpoint continuity but stays invisible to the API's session list).
6. Given `db:push` with both multi-file Prisma schemas, when it completes, then the Session table and the checkpoint tables exist together with no separate migration step.

## Constraints

- **Pool ownership**: one `pg.Pool` built from `DATABASE_URL`, handed to both `@prisma/adapter-pg` (Prisma client construction) and `new PostgresSaver(pool)`. Prisma 7 driver-adapter mode requires the adapter (`@prisma/adapter-pg`, `@prisma/client`, `@langchain/langgraph-checkpoint-postgres`, all installed).
- **Table authority — CLOSED (design challenge verified)**: `checkpointer.prisma` declares the checkpoint tables; `db:push` creates both schemas (multi-file Prisma 7 — `apps/server/src/infra/db/prisma/schemas/`). Every DDL statement in the saver's `dist/migrations.js` is `CREATE TABLE IF NOT EXISTS`, versioned through `checkpoint_migrations` — `saver.setup()` IS idempotent against a `db:push`ed database. Boot therefore calls `setup()` once, unconditionally, idempotently: tables created by either path satisfy both consumers. Development re-confirms this observationally at slice 3 (wiped db → db:push → boot) and records nothing further.
- **Injection only**: `createAgentRuntime` takes `deps.checkpointer` (the langgraph `BaseCheckpointSaver` type); the `MemorySaver` construction moves to test fakes only, not into the runtime.
- **One saver per process (coherent reading, confirmed)**: REPL threads run under the SAME injected checkpointer as API runs — `bun run start -- --cli` composes the single `PostgresSaver` for the whole process, REPL threads persist in the checkpoint tables and simply never receive Session rows; `MemorySaver` survives only as the offline test fake. One injected saver/process is the coherent composition — no split to maintain.
- **Prompt-roles unaffected**: titling needs an LLM but this store stays LLM-free — the titling trigger and its model choice are card 4's (this card only provides `SessionStore.setTitle`).
- **Honest message shape**: read-back returns exactly `{ role: "user" | "ai"; content: string }[]` for the thread, tool-call and synthetic messages excluded, `content` stringified as `lastAiText` does (block arrays flatten). No per-message timestamps (locked out of scope).
- Gates untouched: G1/G2 fine; G3 (one `new ConfigLoader`, one `publish`) untouched — persistence is composed in `main.ts` beside today's composition, not through the services registry; G4 (no global test reset) — suites clean up via their own schemas/databases.
- **Smoke-test placement**: a runnable script (`bun run smoke:pg` in apps/server) + its guard rails: it fails loudly and names Bun's status; it is part of the card's evidence, not a permanent suite.
- Out of scope: HTTP/SSE (card 4), Message table, session deletion cascading into checkpoints, multi-user, retries/queues, Prisma client usage beyond Session, remote DB, PROJECT.md.

## Delivery slices

1. **Persistence module + SessionStore + shared pool** (Prisma over adapter-pg, PostgresSaver constructed) — verification: integration suite against compose postgres (scenario 1); `bun --filter=server run test` still green (offline suites unaffected by the new module).
2. **Checkpointer injection + read-back shape** (`deps.checkpointer`; `readThreadMessages` honest shape; REPL default checkpointer stays injected-by-composition) — verification: agent-runtime suite green with a fake saver injected + the same continuity case live against real postgres (scenarios 2, 3, 5).
3. **`db:push` for both schemas + the concurrent-writes smoke test** — verification: `bun run db:push` succeeds against a wiped compose postgres, boot runs on it, and `bun run smoke:pg` passes (scenarios 4, 6) — this is the Bun-pin gate; escalate to the user on failure.

## Verification

- Profile: **integration** (real compose postgres for persistence paths), with the offline suites staying green (**local-real off-ramp** where Memory-based fakes are the honest seam: adapter extraction and runtime injection are unit-checkable without infra).
- Evidence: `bun --filter=server run test` (offline, everything except the new persistence suites), `bun run infra:start` then the new `src/__tests__/persistence.integration.test.ts` against real postgres (heartbeat-style skip behavior when compose is down, matching the repo's existing `embeddings.integration.test.ts` pattern), `bun run db:push`, and the `smoke:pg` script.
- Rationale: persistence risk is PostgresSaver-Prisma coexistence, restart semantics and Bun 1.3.10's pg layer — none of which a fake can model; fakes remain only where they are the real contract (the injected checkpointer interface).

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| One shared Pool + PostgresSaver + Prisma client composition | `src/persistence/index.ts` (`openPersistence()`, new) | `openPersistence({ databaseUrl })→ { saver, sessions, readThreadMessages, close() }`; one idempotent `saver.setup()` at boot (all its DDL is `CREATE TABLE IF NOT EXISTS`) | `pg`, `@prisma/adapter-pg` + generated client, `@langchain/langgraph-checkpoint-postgres` | integration suite (real db) |
| Session rows | `src/persistence/session-store.ts` | `create/list/get/touch/setTitle` | generated Prisma client | integration suite |
| Thread message read-back | `src/persistence/thread-peek.ts` | `readThreadMessages(saver, threadId) → { role, content }[]` (honest shape) | saver only (pure mapping beside) | unit mapping tests + integration |
| Checkpointer injection | `src/agents/agent-runtime.ts` | `AgentRuntimeDeps.checkpointer` replaces `new MemorySaver()` | langgraph saver types | agent-runtime suite (fake saver) |
| Schemas & push | `src/infra/db/prisma/schemas/` | `schema.prisma` (reshaped Session) + `checkpointer.prisma`; `db:push` | Prisma CLI | db:push result + boot on fresh db |

### Illustrative shape

```ts
// src/persistence/index.ts — composition only; no app code imports the generated
// client from elsewhere after this card
export interface Persistence {
  saver: BaseCheckpointSaver;
  sessions: SessionStore;
  readThreadMessages: (threadId: string) => Promise<{ role: "user" | "ai"; content: string }[]>;
  close(): Promise<void>;
}
export async function openPersistence(deps: { databaseUrl: string }): Promise<Persistence> { /* one pool, two adapters */ }

// src/persistence/session-store.ts
export interface SessionStore {
  create(id: string): Promise<void>;
  list(): Promise<{ id: string; title: string | null; lastMessage: string | null; createdAt: Date; updatedAt: Date }[]>;
  get(id: string): Promise<SessionRow | undefined>;
  touch(id: string, lastMessage: string): Promise<void>;
  setTitle(id: string, title: string): Promise<void>;
}

// agent-runtime.ts — one expression swapped, the comment it carries updated
checkpointer: deps.checkpointer,
```

### Design constraints

- Coordination hidden from callers: pool construction, adapter wiring and the (idempotent, verified) `setup()` call live inside `openPersistence()`; `main.ts` calls one function and hands pieces down.
- Responsibilities deliberately separated: checkpoint storage (changes with langgraph), session listing (changes with the API's contract, card 4), read-back mapping (changes with honest-shape needs) — all cope with restart for the same reason, hence one module folder, three files.
- Public surface justified by: `Persistence` is the ONE new composition object; chat-model/prompts/tools are oblivious.
- Existing capabilities evaluated: Prisma 7 driver adapters (official Bun support documented), `PostgresSaver` (the package's own saver — no hand-rolled saver), `saver.get_tuple` state read for read-back (no custom serialization), multi-file Prisma (already the repo's schema layout).

### Alternatives considered

- **Prisma-owned checkpoints (LangGraph's Prisma checkpointer)**: rejected — the locked decision pins `@langchain/langgraph-checkpoint-postgres`, the maintained saver; Prisma-side checkpoint writing would re-implement langgraph internals.
- **Separate pools for Prisma and PostgresSaver**: rejected — doubles connections for single-user load and breaks the smoke test's point (one pool, two writers).
- **Keep MemorySaver for REPL and Postgres for API (two sinkers, runtime chooses)**: rejected — one saver per process is the coherent reading: one constructor path, one injected checkpointer for both entries, REPL threads persisting with no Session rows; no composition split to maintain.
- **Sessions in the services registry**: rejected — registry owns the metric layer; persistence is a third composition object main owns; G3's one-publish stays undisturbed.
