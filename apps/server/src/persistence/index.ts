/**
 * Persistence composition: ONE pg Pool, two consumers.
 *
 * `openPersistence` is the whole public surface of this folder: from a single
 * `DATABASE_URL` pool it composes the Prisma client (driver adapter, Session
 * rows) and langgraph's `PostgresSaver` (the checkpointer tables), and calls
 * the saver's `setup()` once, unconditionally. That call is idempotent by
 * fact — every DDL statement in the saver's own migrations is
 * `CREATE TABLE IF NOT EXISTS`, versioned through `checkpoint_migrations` —
 * so a migrated database satisfies it as-is, and deliberately so: boot
 * must not have to know whether the tables came from `migrate deploy` or from here.
 *
 * `PrismaClient` is the generated source-tree client and THIS module is its
 * one composition site: app code hands pieces down (`saver`, `sessions`,
 * `readThreadMessages`), never the client or the pool. Checkpoint storage
 * changes with langgraph, session listing with the API contract, and the
 * read-back mapping with honest-shape needs — hence one module folder, three
 * files, each its own owner (`session-store.ts`, `thread-peek.ts`).
 *
 * The pool's fatal-logger: this pool is the process's first long-lived DB
 * holder, and an idle-client failure (postgres restart, network drop) emits
 * `'error'` on the pool — with NO listener, the EventEmitter kills the process
 * with the opaque "Unhandled 'error' event". `openPersistence` attaches a
 * listener whose posture is fail-loud, never a swallow: the cause is named on
 * stderr and the pool is closed. The stderr write is deliberate and
 * documented here — production modules keep their channels silent for the
 * REPL/`--ask` contracts, but a process-level fatal handler stands outside
 * those contracts (the same posture boot's `console.error` on a failed
 * generation takes).
 *
 * Consumed by `main.ts` (composition) and the persistence integration suite;
 * the services registry is untouched and the saver is passed as a plain
 * injected checkpointer (`AgentRuntimeDeps.checkpointer`), NOT through the
 * registry.
 */

import { PrismaPg } from "@prisma/adapter-pg";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import pg from "pg";
import { PrismaClient } from "../infra/db/generated/prisma/client";
import { createSessionStore, type SessionStore } from "./session-store";
import { readThreadMessages, type ThreadMessage } from "./thread-peek";

/**
 * The pool's connect timeout, in milliseconds (docker-deployment hardening):
 * without it a BLACKHOLED postgres (SYN dropped, not refused) makes
 * `pool.query` hang until the OS TCP timeout, so `/api/health` stalls instead
 * of answering 503. The value bounds ESTABLISHING connections only, never
 * query duration — Prisma session traffic and checkpoint writes are
 * unaffected (steady-state connections are already established). Slightly
 * above the integration gate's own 2s probe so a slow-starting compose
 * postgres still opens.
 */
const PG_CONNECT_TIMEOUT_MS = 5_000;

/** What one `DATABASE_URL` buys the process: pieces, not clients. */
export interface Persistence {
	/** The process's ONE langgraph checkpointer (injected into the runtime, not registry-owned). */
	saver: BaseCheckpointSaver;
	/** The Prisma-backed Session row store (the API's conversations; card 4 consumes the list). */
	sessions: SessionStore;
	/** A thread's user/ai turns, read back from REAL checkpoint storage. */
	readThreadMessages: (threadId: string) => Promise<ThreadMessage[]>;
	/**
	 * Postgres reachability probe (docker-deployment card): `SELECT 1` over
	 * the shared pool, resolving silently on health and THROWING on
	 * unreachability — the route maps the throw, this folder keeps the pool.
	 * Deliberately the ONLY read-nothing statement: it never touches
	 * Prisma-managed tables, so it answers even on a pre-`migrate deploy` database.
	 */
	ping: () => Promise<void>;
	/** End both consumers over the ONE pool: Prisma first, then the pool itself. */
	close(): Promise<void>;
}

/**
 * One pool, two adapters, one idempotent `setup()`. `PrismaPg` and
 * `PostgresSaver` share the same `pg.Pool` — the smoke test's whole point is
 * that this pair (Prisma session upserts + checkpoint payloads) interleaves
 * over one pool without colliding.
 *
 * Open-handle-on-throw: any failure after the pool is created (the Prisma
 * client, `saver.setup()`) surfaces as an uncaught exception — Bun terminates
 * the process regardless, so there is no hang to manage and no lingering
 * resource: the pool dies with the failed process, not by a `finally` here.
 */
export async function openPersistence(deps: { databaseUrl: string }): Promise<Persistence> {
	const pool = new pg.Pool({ connectionString: deps.databaseUrl, connectionTimeoutMillis: PG_CONNECT_TIMEOUT_MS });
	// The fatal-logger (see the header): an idle-client failure would otherwise
	// escape listener-less as "Unhandled 'error' event". The named stderr line
	// and the pool close are the fail-loud posture — the pool's callers fail
	// fast on its death instead of a silent swallow hiding the outage.
	pool.on("error", (error: Error) => {
		console.error(
			"persistence: the shared pg pool hit an idle-client error and is closing — " +
				`${error instanceof Error ? error.message : String(error)}`,
		);
		void pool.end().catch(() => undefined);
	});
	const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
	const saver = new PostgresSaver(pool);
	await saver.setup();
	return {
		saver,
		sessions: createSessionStore(prisma),
		readThreadMessages: (threadId: string) => readThreadMessages(saver, threadId),
		ping: async () => {
			await pool.query("SELECT 1");
		},
		close: async (): Promise<void> => {
			// Prisma has no independent pool to drain (it borrows ours), but its
			// disconnect releases adapter state; then the pool ends for both —
			// UNLESS the fatal-logger already ended it after an idle-client
			// failure (mutual exclusion): pg-pool rejects a second `end()` with
			// "Called end on pool more than once", so `ending` — pg-pool's own
			// state flag, undeclared in its types — is read before ending.
			await prisma.$disconnect();
			if (!(pool as unknown as { ending?: boolean }).ending) {
				await pool.end();
			}
		},
	};
}
