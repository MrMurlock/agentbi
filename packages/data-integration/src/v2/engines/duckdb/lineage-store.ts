import { canonicalize } from "../../kernel/ids";
import { OperationError, ResourceError } from "../../kernel/errors";
import type { LineageStore, StructuredStore } from "../../kernel/ports";
import type { ColumnSchema, LineageNode, OperationSpec, ReferenceId, SessionKey } from "../../kernel/types";

export const LINEAGE_TABLE = "_di_lineage";
export const LINEAGE_PARENTS_TABLE = "_di_lineage_parents";

const LINEAGE_DDL = `
CREATE TABLE IF NOT EXISTS ${LINEAGE_TABLE} (
	"id" VARCHAR PRIMARY KEY,
	"operation" VARCHAR NOT NULL,
	"parents" VARCHAR NOT NULL,
	"provenance" VARCHAR,
	"session" VARCHAR,
	"created_at" VARCHAR NOT NULL,
	"schema" VARCHAR NOT NULL,
	"row_count" BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS ${LINEAGE_PARENTS_TABLE} (
	"child_id" VARCHAR NOT NULL,
	"parent_id" VARCHAR NOT NULL,
	"position" INTEGER NOT NULL
);`;

interface LineageRow {
	id: unknown;
	operation: unknown;
	parents: unknown;
	provenance: unknown;
	session: unknown;
	created_at: unknown;
	schema: unknown;
	row_count: unknown;
}

function parseJsonField(value: unknown, nodeId: string, field: string): unknown {
	try {
		return JSON.parse(String(value));
	} catch (error) {
		throw new ResourceError(`Corrupted lineage record "${nodeId}": field "${field}" is not valid JSON`, {
			cause: error,
		});
	}
}

function mapRow(row: LineageRow): LineageNode {
	const id = String(row.id);
	const parents = parseJsonField(row.parents, id, "parents") as ReferenceId[];
	const schema = parseJsonField(row.schema, id, "schema") as ColumnSchema[];
	return {
		id,
		operation: parseJsonField(row.operation, id, "operation") as OperationSpec,
		parents,
		provenance: row.provenance === null || row.provenance === undefined ? undefined : String(row.provenance),
		session: row.session === null || row.session === undefined ? undefined : String(row.session),
		createdAt: String(row.created_at),
		schema,
		rowCount: Number(row.row_count),
	};
}

/**
 * Default lineage store: metadata tables inside the same database file as the
 * data (spec AD-8). Built on any StructuredStore; the default wiring shares the
 * DuckDB engine's persistent connection.
 */
export class StoreBackedLineageStore implements LineageStore {
	constructor(private readonly store: StructuredStore) {}

	async initialize(): Promise<void> {
		await this.store.executeScript(LINEAGE_DDL);
	}

	async record(node: LineageNode): Promise<void> {
		const operation = canonicalize(node.operation);
		const parents = canonicalize(node.parents);
		const schema = canonicalize(node.schema);
		const parameters = [
			node.id,
			operation,
			parents,
			node.provenance ?? null,
			node.session ?? null,
			node.createdAt,
			schema,
			node.rowCount,
		];
		await this.store.execute(`DELETE FROM ${LINEAGE_TABLE} WHERE "id" = ?`, [node.id]);
		await this.store.execute(`DELETE FROM ${LINEAGE_PARENTS_TABLE} WHERE "child_id" = ?`, [node.id]);
		await this.store.execute(
			`INSERT INTO ${LINEAGE_TABLE} ("id", "operation", "parents", "provenance", "session", "created_at", "schema", "row_count") VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			parameters,
		);
		for (let index = 0; index < node.parents.length; index += 1) {
			const parentId = node.parents[index];
			if (parentId !== undefined) {
				await this.store.execute(
					`INSERT INTO ${LINEAGE_PARENTS_TABLE} ("child_id", "parent_id", "position") VALUES (?, ?, ?)`,
					[node.id, parentId, index],
				);
			}
		}
	}

	async get(id: ReferenceId): Promise<LineageNode | undefined> {
		const rows = await this.store.execute(`SELECT * FROM ${LINEAGE_TABLE} WHERE "id" = ?`, [id]);
		const row = rows[0];
		if (!row) {
			return undefined;
		}
		return mapRow(row as unknown as LineageRow);
	}

	private async nodesWhere(whereSql: string, parameters: unknown[]): Promise<LineageNode[]> {
		const rows = await this.store.execute(
			`SELECT l.* FROM ${LINEAGE_TABLE} l ${whereSql}`,
			parameters,
		);
		return rows.map((row) => mapRow(row as unknown as LineageRow));
	}

	async listBySession(session: SessionKey): Promise<LineageNode[]> {
		return this.nodesWhere(`WHERE l."session" = ?`, [session]);
	}

	async listCreatedBefore(isoDate: string): Promise<LineageNode[]> {
		return this.nodesWhere(`WHERE l."created_at" < ?`, [isoDate]);
	}

	async listAll(): Promise<LineageNode[]> {
		return this.nodesWhere("", []);
	}

	async dependents(id: ReferenceId): Promise<LineageNode[]> {
		const rows = await this.store.execute(
			`SELECT l.* FROM ${LINEAGE_TABLE} l JOIN ${LINEAGE_PARENTS_TABLE} p ON l."id" = p."child_id" WHERE p."parent_id" = ? ORDER BY p."position"`,
			[id],
		);
		return rows.map((row) => mapRow(row as unknown as LineageRow));
	}

	async delete(id: ReferenceId): Promise<void> {
		const existing = await this.get(id);
		if (!existing) {
			throw new ResourceError(`Unknown lineage node "${id}"`);
		}
		await this.store.execute(`DELETE FROM ${LINEAGE_TABLE} WHERE "id" = ?`, [id]);
		await this.store.execute(`DELETE FROM ${LINEAGE_PARENTS_TABLE} WHERE "child_id" = ?`, [id]);
	}

	async deleteMany(ids: ReferenceId[]): Promise<void> {
		for (const id of ids) {
			await this.delete(id);
		}
	}

	async status(): Promise<boolean> {
		return this.store.status();
	}

	async close(): Promise<void> {
		// The backing store owns the connection lifecycle; nothing to release here.
	}
}
