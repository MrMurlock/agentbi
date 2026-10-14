/**
 * The Session row store: one optional-title row per API conversation, keyed by
 * the thread id itself — `id` IS `thread_id`, no surrogate key.
 *
 * Deliberately LLM-free: `setTitle` is the ONLY titling affordance, and the
 * trigger and its model choice live elsewhere (the API slice, card 4). What
 * `create` signals on a duplicate is this store's only policy decision: the
 * row already existing is not a persistence failure, it is an ORCHESTRATION
 * fact the caller must be able to react to — so it surfaces as a distinguishable
 * `SessionExistsError` (Prisma's unique-violation P2002 re-thrown with a name),
 * and the route decides what a 409 looks like in card 4's terms.
 *
 * `touch` writes `lastMessage` (and `updatedAt` rides Prisma's `@updatedAt`)
 * — exactly the two columns every delivered answer leaves behind.
 */

import type { PrismaClient } from "../infra/db/generated/prisma/client";

export interface SessionRow {
	id: string;
	title: string | null;
	lastMessage: string | null;
	createdAt: Date;
	updatedAt: Date;
}

/** `create` on an id that already has a row — named, so the caller can react. */
export class SessionExistsError extends Error {
	readonly id: string;

	constructor(id: string) {
		super(`Session '${id}' already exists.`);
		this.name = "SessionExistsError";
		this.id = id;
	}
}

export interface SessionStore {
	/** Insert the empty-title row; duplicate id → `SessionExistsError`. */
	create(id: string): Promise<void>;
	/** The rows, newest first (card 4's list source). */
	list(): Promise<SessionRow[]>;
	/** The row, or `undefined` — unknown ids report absence without throwing. */
	get(id: string): Promise<SessionRow | undefined>;
	/** Record the last delivered answer: `lastMessage` + `updatedAt`. */
	touch(id: string, lastMessage: string): Promise<void>;
	/** Rename (the titling flow's only write affordance). */
	setTitle(id: string, title: string): Promise<void>;
}

/** Prisma's unique-violation code (P2002) travels on a `code` field of the error it throws. */
function isUniqueViolation(error: unknown): boolean {
	return (
		error instanceof Error &&
		"code" in error &&
		(error as { code?: unknown }).code === "P2002"
	);
}

function toRow(raw: {
	id: string;
	title: string | null;
	lastMessage: string | null;
	createdAt: Date;
	updatedAt: Date;
}): SessionRow {
	return {
		id: raw.id,
		title: raw.title,
		lastMessage: raw.lastMessage,
		createdAt: raw.createdAt,
		updatedAt: raw.updatedAt,
	};
}

export function createSessionStore(prisma: PrismaClient): SessionStore {
	return {
		async create(id: string): Promise<void> {
			try {
				await prisma.session.create({ data: { id } });
			} catch (error) {
				if (isUniqueViolation(error)) {
					throw new SessionExistsError(id);
				}
				throw error;
			}
		},
		async list(): Promise<SessionRow[]> {
			const rows = await prisma.session.findMany({ orderBy: { createdAt: "desc" } });
			return rows.map(toRow);
		},
		async get(id: string): Promise<SessionRow | undefined> {
			const row = await prisma.session.findUnique({ where: { id } });
			return row === null ? undefined : toRow(row);
		},
		async touch(id: string, lastMessage: string): Promise<void> {
			await prisma.session.update({ where: { id }, data: { lastMessage } });
		},
		async setTitle(id: string, title: string): Promise<void> {
			await prisma.session.update({ where: { id }, data: { title } });
		},
	};
}
