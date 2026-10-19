/**
 * The REAL-postgres pass of the persistence layer: one shared pool behind
 * both consumers, the Session store, the checkpointer's durable continuity,
 * and the honest thread read-back. Opt-in by infra availability — the file
 * probes the database BEFORE constructing anything, so a down compose
 * postgres bails cleanly and `bun --filter=server run test` (`bun test src`,
 * which sweeps this file) fails nothing when the stack is off. Probe
 * precedent: the embeddings integration suite's heartbeat.
 *
 * Scenarios covered (the card's 1, 2, 3, 5-adjacent):
 * - the REAL `ping()` — the health route's probe, `SELECT 1` over the shared
 *   pool, composed from the same `openPersistence` the server composes;
 * - the Session store roundtrip, including the duplicate-create signal and
 *   the unknown-id absence contract (scenario 1);
 * - `readThreadMessages` over a REAL agent run carried by the REAL saver —
 *   the mapping's shape against checkpoint data that went over the wire
 *   (scenario 2), INCLUDING the root-level tool activity a real delegation
 *   records: the tool-calling ai turn (with `toolCalls`) and its ToolMessage
 *   (role "tool");
 * - the pool's fatal-logger: the 'error' listener attached at open, exercised
 *   with a fake idle-client failure (named on stderr, pool closed, no throw);
 * - thread continuity where MEMORY cannot be the witness: two asks under one
 *   thread with the whole persistence closed and re-opened between them (the
 *   "process restart" simulation; the models stay scripted/offline — only
 *   the persistence is real, which is what scenario 3 demands).
 */

import { describe, expect, it, beforeAll, afterAll } from "bun:test";
import type { BaseMessage } from "@langchain/core/messages";
import pg from "pg";
import { openPersistence, type Persistence } from "../persistence";
import { SessionExistsError } from "../persistence/session-store";
import { type ScriptedResponder, agentRtHarness } from "../agents/__tests__/scripted";

/** Same env name main composes with (Bun loads apps/server/.env from cwd). */
const DATABASE_URL = process.env.DATABASE_URL;

/** Probe only: a two-second SELECT through a throwaway pool. `true` only when the compose postgres answers. */
async function postgresUp(): Promise<boolean> {
	if (DATABASE_URL === undefined) {
		return false;
	}
	try {
		const pool = new pg.Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 2000, max: 2 });
		try {
			const result = await pool.query("SELECT 1");
			return result.rowCount === 1;
		} finally {
			await pool.end();
		}
	} catch {
		return false;
	}
}

const probe = await postgresUp();

if (probe) {
	describe("persistence integration (real compose postgres)", () => {
		let persistence: Persistence;

		beforeAll(async () => {
			persistence = await openPersistence({ databaseUrl: DATABASE_URL as string });
		});
		afterAll(async () => {
			await persistence.close();
		});

		/** Test rows carry this prefix; cleanup runs through raw SQL (the store has no delete verb). */
		const TEST_PREFIX = "persistence-it-";

		async function cleanupSessions(ids: string[]): Promise<void> {
			if (ids.length === 0) {
				return;
			}
			const pool = new pg.Pool({ connectionString: DATABASE_URL as string, max: 2 });
			try {
				await pool.query(`DELETE FROM "Session" WHERE id = ANY($1)`, [ids]);
			} finally {
				await pool.end();
			}
		}

		it("ping resolves over the compose postgres — the health route's REAL composition", async () => {
			// Resolve silently: the route's 200 shape is exercised offline by the
			// health suite; here the REAL pool answers the probe for real.
			await persistence.ping();
		}, 10_000);

		it("Session store roundtrip: create/list/get/touch/setTitle, then the row survives it all", async () => {
			const id = `${TEST_PREFIX}row-${crypto.randomUUID()}`;
			await persistence.sessions.create(id);
			try {
				// create inserts the empty-title row: no title, no lastMessage.
				const fresh = await persistence.sessions.get(id);
				expect(fresh?.id).toBe(id);
				expect(fresh?.title).toBeNull();
				expect(fresh?.lastMessage).toBeNull();

				// touch writes lastMessage; updatedAt rides along (@updatedAt).
				await persistence.sessions.touch(id, "última respuesta");
				const touched = await persistence.sessions.get(id);
				expect(touched?.lastMessage).toBe("última respuesta");
				expect(touched?.updatedAt.getTime()).toBeGreaterThanOrEqual(touched?.createdAt.getTime() ?? 0);

				// setTitle is the titling affordance and nothing else.
				await persistence.sessions.setTitle(id, "Sesión de prueba");
				const titled = await persistence.sessions.get(id);
				expect(titled?.title).toBe("Sesión de prueba");
				expect(titled?.lastMessage).toBe("última respuesta");

				// list() carries the row with the same caller-facing shape.
				const listing = await persistence.sessions.list();
				const listed = listing.find((row) => row.id === id);
				expect(listed?.title).toBe("Sesión de prueba");
				expect(listed?.createdAt).toBeInstanceOf(Date);
				expect(listed?.updatedAt).toBeInstanceOf(Date);

				// duplicate create signals the caller-side fact, distinguishably.
				try {
					await persistence.sessions.create(id);
					expect.unreachable("duplicate create must not pass");
				} catch (error) {
					expect(error).toBeInstanceOf(SessionExistsError);
					expect((error as SessionExistsError).id).toBe(id);
				}

				// unknown ids report absence without throwing.
				expect(await persistence.sessions.get(`${TEST_PREFIX}missing-${crypto.randomUUID()}`)).toBeUndefined();

				// Durable by being IN postgres: a fresh reader over the same
				// DATABASE_URL — the restart simulation's spine — sees the row
				// with all four writes intact.
				const reOpened = await openPersistence({ databaseUrl: DATABASE_URL as string });
				try {
					const fromNewProcess = await reOpened.sessions.get(id);
					expect(fromNewProcess?.title).toBe("Sesión de prueba");
					expect(fromNewProcess?.lastMessage).toBe("última respuesta");
				} finally {
					await reOpened.close();
				}
			} finally {
				await cleanupSessions([id]);
			}
		}, 20_000);

		it("readThreadMessages returns the thread's user/ai turns from REAL checkpoint storage", async () => {
			const threadId = `${TEST_PREFIX}peek-${crypto.randomUUID()}`;
			// Deterministic replies: the orchestrator answers by WHICH ask it is
			// on — by how many human turns it received, the continuity signal
			// at the model's own seam.
			const asks = ["primera respuesta", "segunda respuesta"];
			const rule: ScriptedResponder = (messages: BaseMessage[]) => {
				const askIndex = messages.filter((m) => m.getType() === "human").length - 1;
				return asks[askIndex] ?? "sin guion";
			};
			const harness = await agentRtHarness({
				orchestrator: rule,
				subagents: () => "ok",
				// The REAL saver — the same one the shared pool backs.
				checkpointer: persistence.saver,
			});
			try {
				const first = await harness.runtime.ask("primera pregunta", threadId);
				expect(first).toBe("primera respuesta");
				const second = await harness.runtime.ask("segunda pregunta", threadId);
				expect(second).toBe("segunda respuesta");

				// The honest read-back shape: user/ai pairs, oldest first,
				// contents carried verbatim — off REAL serialized checkpoint bytes.
				const messages = await persistence.readThreadMessages(threadId);
				expect(messages.map((m) => m.role)).toEqual(["user", "ai", "user", "ai"]);
				expect(messages[0]?.content).toBe("primera pregunta");
				expect(messages[1]?.content).toBe("primera respuesta");
				expect(messages[2]?.content).toBe("segunda pregunta");
				expect(messages[3]?.content).toBe("segunda respuesta");

				// A thread that never ran is an empty list, not a throw.
				expect(await persistence.readThreadMessages(`${TEST_PREFIX}empty-${crypto.randomUUID()}`)).toEqual([]);
			} finally {
				await persistence.saver.deleteThread(threadId);
			}
		}, 30_000);

		it("readThreadMessages surfaces root-level tool activity from a REAL delegation: the tool-calling ai turn and its ToolMessage", async () => {
			const threadId = `${TEST_PREFIX}delegation-${crypto.randomUUID()}`;
			// The delegation shape the offline suites pin: ONE task tool call,
			// then the aggregate over the tool result. The tool-call turn IS an
			// ai message in the persisted thread (empty text, tool_calls set) and
			// its ToolMessage the activity record — both surface now, the
			// frontend's rebuild for old threads.
			const harness = await agentRtHarness({
				orchestrator: (messages: BaseMessage[]) => {
					const last = messages[messages.length - 1];
					if (last?.getType() !== "tool") {
						return {
							toolCalls: [
								{ name: "task", args: { description: "el análisis comercial", subagent_type: "domain-comercial" }, id: "c" },
							],
						};
					}
					return "el agregado final";
				},
				subagents: () => "respuesta del subagente",
				// The REAL saver — the shared pool backs this run.
				checkpointer: persistence.saver,
			});
			try {
				const answer = await harness.runtime.ask("¿Cómo va el comercial?", threadId);
				expect(answer).toBe("el agregado final");

				// The conversation PLUS the tool activity, in checkpoint order:
				// the ask, the tool-calling ai turn (task_calls on it), the task
				// result as a role-"tool" entry, and the final aggregate.
				const messages = await persistence.readThreadMessages(threadId);
				expect(messages.map((m) => m.role)).toEqual(["user", "ai", "tool", "ai"]);
				expect(messages[1]?.toolCalls?.[0]?.name).toBe("task");
				expect(messages[1]?.toolCalls?.[0]?.args["subagent_type"]).toBe("domain-comercial");
				expect(messages[0]?.content).toBe("¿Cómo va el comercial?");
				expect(messages[3]?.content).toBe("el agregado final");
				expect(messages[2]?.toolName).toBe("task");
				expect(messages[2]?.status).toBe("ok");
				expect(messages[2]?.toolCallId).toBe("c");
			} finally {
				await persistence.saver.deleteThread(threadId);
			}
		}, 30_000);

		it("the pool's fatal-logger is attached: a fake idle-client error is named on stderr, closes the pool, and does not throw", async () => {
			// The pool is NOT on the Persistence surface (pieces, not clients),
			// so the ONE openPersistence constructs is caught by intercepting
			// `pg.Pool` for the duration of the open.
			const OriginalPool = pg.Pool;
			let spiedPool: pg.Pool | undefined;
			class SpyPool extends OriginalPool {
				constructor(...args: ConstructorParameters<typeof OriginalPool>) {
					super(...args);
					spiedPool = this;
				}
			}
			const pgModule = pg as unknown as { Pool: typeof OriginalPool };
			pgModule.Pool = SpyPool;
			const spied = await openPersistence({ databaseUrl: DATABASE_URL as string });
			pgModule.Pool = OriginalPool;
			try {
				// Attached AT OPEN: exactly one 'error' listener on the pool.
				expect(spiedPool).toBeDefined();
				expect(spiedPool?.listenerCount("error")).toBe(1);

				// The fake idle-client failure (postgres restart, network drop):
				// emitting on the pool must NOT throw — the unhandled
				// "Unhandled 'error' event" crash is the failure mode this fix
				// exists for — the handler must name the cause on its stderr
				// channel (console; Bun's console does not route through
				// process.stderr.write from JS, so the swap is on console.error,
				// the boot.test.ts precedent), and it must close the pool
				// (pg-pool flips its `ending` flag synchronously inside `end()`).
				const stderrWrites: string[] = [];
				const originalError = console.error;
				console.error = (...args: unknown[]) => {
					stderrWrites.push(args.map(String).join(" "));
				};
				try {
					spiedPool?.emit("error", new Error("dao: el sistema se apagó"));
				} finally {
					console.error = originalError;
				}
				const named = stderrWrites.join("\n");
				expect(named).toContain("persistence");
				expect(named).toContain("dao: el sistema se apagó");
				expect((spiedPool as unknown as { ending?: boolean }).ending).toBe(true);
			} finally {
				// The double-end is pg-pool's outright rejection ("Called end on
				// pool more than once") — exactly what `close` guards: an
				// already-ending pool must close cleanly, no unhandled rejection.
				await spied.close();
			}
		}, 15_000);

		it(
			"two asks under one thread with a FULL persistence close/re-open between them: " +
				"the second answer reflects the first conversation (scenario 3, memory cannot fake this)",
			async () => {
				const threadId = `${TEST_PREFIX}restart-${crypto.randomUUID()}`;
				const MARKER = "el-plan-de-ventas-9812";

				// Run 1 — its own `openPersistence` (its own pool AND saver).
				const first = await openPersistence({ databaseUrl: DATABASE_URL as string });
				try {
					const harnessOne = await agentRtHarness({
						orchestrator: (messages: BaseMessage[]) =>
							messages.some((m) => m.text.includes(MARKER)) ? "anotado" : "nada que anotar",
						subagents: () => "ok",
						checkpointer: first.saver,
					});
					const answer = await harnessOne.runtime.ask(`Recuerda esto: ${MARKER}`, threadId);
					expect(answer).toBe("anotado");
				} finally {
					// Process-restart simulation: the pool and BOTH consumers die here.
					await first.close();
				}

				// Run 2 — nothing carried over except postgres itself: a FRESH
				// pool, a FRESH saver, a FRESH runtime. If the checkpointer were
				// memory-backed, the second ask could not see the first thread.
				const second = await openPersistence({ databaseUrl: DATABASE_URL as string });
				try {
					const harnessTwo = await agentRtHarness({
						// The second run's orchestrator only KNOWS what its input
						// messages say: a positive answer means the previous turns
						// came back from real checkpoint storage.
						orchestrator: (messages: BaseMessage[]) =>
							messages.some((m) => m.text.includes(MARKER)) ? `recuerdo ${MARKER}` : "no recuerdo nada",
						subagents: () => "ok",
						checkpointer: second.saver,
					});
					const recalled = await harnessTwo.runtime.ask("¿Qué número te dije?", threadId);
					expect(recalled).toContain(MARKER);
				} finally {
					await second.saver.deleteThread(threadId);
					await second.close();
				}
			},
			30_000,
		);
	});
} else {
	describe.skip("persistence integration (real compose postgres) — database down or DATABASE_URL unset", () => {});
}
