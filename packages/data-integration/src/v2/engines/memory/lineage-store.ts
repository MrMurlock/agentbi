import type { ColumnSchema, LineageNode, ReferenceId, SessionKey } from "../../kernel/types";
import { ResourceError } from "../../kernel/errors";
import type { LineageStore } from "../../kernel/ports";

export class MemoryLineageStore implements LineageStore {
	private nodes = new Map<ReferenceId, LineageNode>();

	async record(node: LineageNode): Promise<void> {
		this.nodes.set(node.id, structuredClone(node));
	}

	async get(id: ReferenceId): Promise<LineageNode | undefined> {
		const node = this.nodes.get(id);
		return node ? structuredClone(node) : undefined;
	}

	async listBySession(session: SessionKey): Promise<LineageNode[]> {
		return [...this.nodes.values()].filter((node) => node.session === session).map((node) => structuredClone(node));
	}

	async listCreatedBefore(isoDate: string): Promise<LineageNode[]> {
		const before = new Date(isoDate).getTime();
		return [...this.nodes.values()]
			.filter((node) => new Date(node.createdAt).getTime() < before)
			.map((node) => structuredClone(node));
	}

	async listAll(): Promise<LineageNode[]> {
		return [...this.nodes.values()].map((node) => structuredClone(node));
	}

	async dependents(id: ReferenceId): Promise<LineageNode[]> {
		return [...this.nodes.values()]
			.filter((node) => node.parents.includes(id))
			.map((node) => structuredClone(node));
	}

	async delete(id: ReferenceId): Promise<void> {
		if (!this.nodes.has(id)) {
			throw new ResourceError(`Unknown lineage node "${id}"`);
		}
		this.nodes.delete(id);
	}

	async deleteMany(ids: ReferenceId[]): Promise<void> {
		for (const id of ids) {
			if (!this.nodes.has(id)) {
				throw new ResourceError(`Unknown lineage node "${id}"`);
			}
		}
		for (const id of ids) {
			this.nodes.delete(id);
		}
	}

	async status(): Promise<boolean> {
		return true;
	}

	async close(): Promise<void> {
		this.nodes.clear();
	}
}
