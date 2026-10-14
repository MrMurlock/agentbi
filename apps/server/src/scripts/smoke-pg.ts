/**
 * Concurrent-writes smoke test: Prisma session upserts and langgraph
 * checkpoint payloads interleaved over ONE pg pool, on this exact Bun.
 *
 * Structure (card-pinned): N parallel workers × several rounds, each round
 * interleaving BOTH write shapes on the shared pool — a same-row Prisma
 * `session.upsert` (every worker hits the SAME shared row, plus its own per
 * worker), and a REAL checkpoint write: a tiny compiled StateGraph invoked
 * through the process's `PostgresSaver`, so the payload is the real
 * serialized shape (BYTEA blobs for the channel values, JSONB metadata,
 * `checkpoint_writes` on top — the size and arity an actual graph run
 * produces, not a hand-built approximation). Every round reads its writes
 * back: the worker's own session row must show exactly what it wrote, and
 * the thread's messages must hold each round's marker at the accumulated
 * count — read back through the honest `readThreadMessages` mapping itself.
 *
 * The workers are in-process parallel loops, not OS processes — the deployed
 * shape is ONE process against the pool, and this smoke keeps that fidelity.
 *
 * Honest power: "finds no breakage in this pattern on Bun <version>". A
 * clean run says Bun stays pinned; a failure is surfaced with the repro and
 * the upgrade decision escalates — this script is the gate's one
 * reproducible witness, card evidence rather than a permanent suite.
 *
 * Usage: bun run smoke:pg  (needs DATABASE_URL and compose postgres up)
 */

import { AIMessage, HumanMessage } from "@langchain/core/messages";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { END, MessagesAnnotation, START, StateGraph } from "@langchain/langgraph";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../infra/db/generated/prisma/client";
import { readThreadMessages } from "../persistence/thread-peek";

/** Rounds each worker interleaves the two write shapes for. */
const ROUNDS = 10;
/** Parallel workers on the ONE pool (same-row contention lives in this count). */
const WORKERS = 8;
/** The shared row every worker upserts: deliberate write contention on ONE id. */
const SHARED_SESSION_PREFIX = "smoke-pg-shared-";
/** Whole-run deadline: a hung write or an exhausted pool fails LOUD, never stalls. */
const WATCHDOG_MS = 240_000;

/**
 * The tiny real graph: user in, one sizeable AI reply out — messages
 * accumulate per round on a per-worker thread (the continuity replay shape),
 * so each round's checkpoint write carries the FULL thread value, exactly
 * like a live conversation. The reply is a marker plus ~64KB of filler — a
 * realistic serialized chunk size for BYTEA.
 */
function buildGraph(saver: PostgresSaver) {
	return new StateGraph(MessagesAnnotation)
		.addNode("agent", async (state) => {
			const last = state.messages[state.messages.length - 1];
			return { messages: [new AIMessage({ content: payload(last?.text ?? "empty") })] };
		})
		.addEdge(START, "agent")
		.addEdge("agent", END)
		.compile({ checkpointer: saver });
}

function payload(marker: string): string {
	return `${marker} :: ${"x".repeat(64 * 1024)}`;
}

/**
 * One worker: ROUNDS sequential rounds, each interleaving Prisma upserts
 * (shared row + its own) with a REAL graph run through the shared saver on
 * its own thread. Nothing is retried: a pool failure surface is exactly what
 * this script must catch.
 */
async function workerLoop(
	worker: number,
	runId: string,
	graph: ReturnType<typeof buildGraph>,
	prisma: PrismaClient,
	saver: PostgresSaver,
): Promise<number> {
	const ownSessionId = `${runId}-own-w${worker}`;
	const threadId = `${runId}-thread-w${worker}`;
	const sharedSessionId = `${SHARED_SESSION_PREFIX}${runId}`;
	for (let round = 1; round <= ROUNDS; round += 1) {
		const lastMessage = `w${worker}-r${round}`;

		// Shape 1 — Prisma, same-row contention: every worker upserts the SAME
		// shared id this round, then keeps its own row's lastMessage current.
		await prisma.session.upsert({
			where: { id: sharedSessionId },
			create: { id: sharedSessionId, lastMessage },
			update: { lastMessage },
		});
		await prisma.session.upsert({
			where: { id: ownSessionId },
			create: { id: ownSessionId, lastMessage },
			update: { lastMessage },
		});

		// Shape 2 — a REAL checkpoint write: the graph's own put + writes carry
		// the whole accumulated thread through the shared pool's saver.
		await graph.invoke(
			{ messages: [new HumanMessage({ content: `round ${round} of worker ${worker}` })] },
			{ configurable: { thread_id: threadId } },
		);

		// Read it ALL back — the write is only proven when the honest mapping
		// (and the row) show it.
		const row = await prisma.session.findUnique({ where: { id: ownSessionId } });
		if (row?.lastMessage !== lastMessage) {
			throw new Error(
				`session read-back mismatch: own session '${ownSessionId}' should hold '${lastMessage}', ` +
					`holds '${row?.lastMessage ?? "nothing"}'`,
			);
		}
		const shared = await prisma.session.findUnique({ where: { id: sharedSessionId } });
		if (shared?.id !== sharedSessionId) {
			throw new Error(`the contended shared session row '${sharedSessionId}' vanished under upsert pressure`);
		}
		const messages = await readThreadMessages(saver, threadId);
		if (messages.length !== round * 2) {
			throw new Error(
				`checkpoint read-back count mismatch: thread '${threadId}' should hold ${round * 2} user/ai ` +
					`turns after ${round} round(s), holds ${messages.length}`,
			);
		}
		expectThreadMessages(messages, worker, threadId);
	}
	return ROUNDS;
}

/** Message at index i is round ⌊i/2⌋+1's turn: the user prompt verbatim, the ai reply carrying it inside the payload. */
function expectThreadMessages(
	messages: { role: "user" | "ai"; content: string }[],
	worker: number,
	threadId: string,
): void {
	messages.forEach((message, index) => {
		const even = index % 2 === 0;
		const expected = `round ${Math.floor(index / 2) + 1} of worker ${worker}`;
		const roleOk = message.role === (even ? "user" : "ai");
		const contentOk = even ? message.content === expected : message.content.startsWith(`${expected} ::`);
		if (!roleOk || !contentOk) {
			throw new Error(
				`checkpoint read-back mismatch: thread '${threadId}' message ${index} (${message.role}) does not ` +
					`match round ${Math.floor(index / 2) + 1}'s turn as written (expected ${even ? "the user prompt" : "the payload marker"}: '${expected.slice(0, 60)}')`,
			);
		}
	});
}

async function main(): Promise<void> {
	const databaseUrl = process.env.DATABASE_URL;
	if (databaseUrl === undefined) {
		throw new Error("smoke:pg needs DATABASE_URL (compose postgres up; Bun loads .env from cwd).");
	}
	const bunLabel = `Bun ${Bun.version}`;

	// ONE pool, both writers — the whole point: Prisma's driver adapter and
	// PostgresSaver must interleave over this pool without exhausting or
	// corrupting it. The pool stays at its default size (10) deliberately
	// against the worker count, so writes queue instead of hanging.
	const pool = new pg.Pool({ connectionString: databaseUrl });
	const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
	const saver = new PostgresSaver(pool);
	await saver.setup(); // idempotent by fact (all DDL is CREATE TABLE IF NOT EXISTS)

	const runId = `smoke-pg-run-${Date.now()}`;
	const graph = buildGraph(saver);
	console.log(`smoke:pg — ${WORKERS} workers × ${ROUNDS} rounds on one pg pool (${bunLabel})`);

	let watchdogId: ReturnType<typeof setTimeout> | undefined;
	try {
		// The race: the run finishes, or the watchdog names the failure loudly.
		// A stalled write or an exhausted pool is a FAILURE, never a hang.
		const runAll = Promise.allSettled(
			Array.from({ length: WORKERS }, (_unused, index) => workerLoop(index + 1, runId, graph, prisma, saver)),
		);
		const started = performance.now();
		const results = await Promise.race([
			runAll,
			new Promise<never>((_resolve, reject) => {
				watchdogId = setTimeout(
					() =>
						reject(
							new Error(
								`smoke:pg ran past ${WATCHDOG_MS}ms — a hung write or pool exhaustion is a FAILURE here, ` +
									`not a stall. Bun: ${bunLabel}.`,
							),
						),
					WATCHDOG_MS,
				);
			}),
		]);

		const failures = results.flatMap((result, index) => {
			const worker = index + 1;
			return result.status === "rejected" ? [{ worker, reason: result.reason }] : [];
		});

		for (const failure of failures) {
			const detail = failure.reason instanceof Error ? failure.reason.message : String(failure.reason);
			console.error(`smoke:pg FAILURE — worker ${failure.worker}: ${detail}`);
			if (failure.reason instanceof Error && failure.reason.stack !== undefined) {
				console.error(failure.reason.stack);
			}
		}
		if (failures.length > 0) {
			process.exitCode = 1;
			console.error(
				`smoke:pg FAILED on ${bunLabel} — ${failures.length}/${WORKERS} worker(s) hit a break in the ` +
					"concurrent Prisma+checkpoint pattern; surface the repro, the Bun-pin decision escalates. " +
					"(Repro: bun run smoke:pg against the same compose postgres.)",
			);
			return;
		}
		// The gate's success line, with the honest power stated.
		const seconds = ((performance.now() - started) / 1000).toFixed(1);
		console.log(
			`smoke:pg PASS — ${WORKERS} parallel workers × ${ROUNDS} rounds of interleaved Prisma session ` +
				"upserts (same-row contention included) and real checkpoint writes, all read back clean over one " +
				`pg pool in ${seconds}s; found no breakage in this pattern on ${bunLabel}. Bun stays pinned.`,
		);
	} finally {
		clearTimeout(watchdogId);
		// Cleanup through the same runtime: the threads' checkpoint rows and
		// this run's session rows are evidence, not data. Never race a failed
		// run's result against cleanup — both outcomes print, then exit.
		for (let worker = 1; worker <= WORKERS; worker += 1) {
			await saver.deleteThread(`${runId}-thread-w${worker}`).catch(() => undefined);
		}
		const removedMany = await prisma.session
			.deleteMany({ where: { OR: [{ id: { contains: runId } }, { id: { contains: SHARED_SESSION_PREFIX } }] } })
			.catch(() => ({ count: 0 }));
		await prisma.$disconnect().catch(() => undefined);
		await pool.end().catch(() => undefined);
		console.log(`smoke:pg cleanup — deleted ${removedMany.count} session row(s) and the run's checkpoint threads`);
	}
}

await main();
