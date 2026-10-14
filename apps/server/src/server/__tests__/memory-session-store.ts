/**
 * The offline SessionStore: an in-memory stub with the interface's own shape —
 * NOT a suite, a test-local double. The card 3 store needs postgres for real;
 * the offline server suites drive ROUTES and PUMPING, not persistence, so a
 * stub that answers in order and records writes is the honest stand-in. The
 * real-store semantics the stub mirrors: unique ids (`SessionExistsError` on
 * duplicate), newest-first listing, and the two writes (`touch`, `setTitle`)
 * mutating the SAME row objects the reads return.
 */

import { SessionExistsError, type SessionRow, type SessionStore } from "../../persistence/session-store";

export function memorySessionStore(): SessionStore {
	const rows = new Map<string, SessionRow>();
	// One fixed creation stamp: the stub's ordering claims (newest first) are
	// about the row's own `createdAt`, not about wall time.
	const stamp = new Date(0);
	return {
		async create(id: string): Promise<void> {
			if (rows.has(id)) {
				throw new SessionExistsError(id);
			}
			rows.set(id, { id, title: null, lastMessage: null, createdAt: stamp, updatedAt: stamp });
		},
		async list(): Promise<SessionRow[]> {
			return [...rows.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
		},
		async get(id: string): Promise<SessionRow | undefined> {
			return rows.get(id);
		},
		async touch(id: string, lastMessage: string): Promise<void> {
			const row = rows.get(id);
			if (row === undefined) {
				throw new Error(`stub: touching unknown session '${id}'`);
			}
			row.lastMessage = lastMessage;
			row.updatedAt = new Date();
		},
		async setTitle(id: string, title: string): Promise<void> {
			const row = rows.get(id);
			if (row === undefined) {
				throw new Error(`stub: titling unknown session '${id}'`);
			}
			row.title = title;
			row.updatedAt = new Date();
		},
	};
}
