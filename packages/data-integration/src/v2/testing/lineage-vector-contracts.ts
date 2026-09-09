import { describe, expect, test } from "bun:test";
import type { LineageStore, VectorStore } from "../kernel/ports";
import type { LineageNode, VectorDocument } from "../kernel/types";

export interface ManagedStore<T> {
	store: T;
	dispose: () => Promise<void>;
}

const baseNode: LineageNode = {
	id: "node_a",
	operation: { kind: "ingest", table: "t_a", ephemeral: false },
	parents: [],
	provenance: "contabilidad",
	session: "session_1",
	createdAt: "2026-09-08T10:00:00.000Z",
	schema: [{ name: "id", type: "INTEGER" }],
	rowCount: 3,
};

function childNode(id: string, parentId: string, session?: string): LineageNode {
	return {
		id,
		operation: { kind: "filter", conditions: [] },
		parents: [parentId],
		session,
		createdAt: "2026-09-08T10:01:00.000Z",
		schema: [{ name: "id", type: "INTEGER" }],
		rowCount: 2,
	};
}

export function lineageStoreContractSuite(make: () => Promise<ManagedStore<LineageStore>>): void {
	describe("lineage store contract", () => {
		test("records and returns nodes by id", async () => {
			const { store, dispose } = await make();
			try {
				await store.record(baseNode);
				const loaded = await store.get("node_a");
				expect(loaded).toEqual(baseNode);
				expect(await store.get("missing")).toBeUndefined();
			} finally {
				await dispose();
			}
		});

		test("lists nodes by session and by creation date", async () => {
			const { store, dispose } = await make();
			try {
				await store.record(baseNode);
				await store.record(childNode("node_b", "node_a", "session_2"));
				await store.record(childNode("node_c", "node_a"));

				const session1 = await store.listBySession("session_1");
				const session2 = await store.listBySession("session_2");
				expect(session1.map((node) => node.id)).toEqual(["node_a"]);
				expect(session2.map((node) => node.id)).toEqual(["node_b"]);

				const before = await store.listCreatedBefore("2026-09-08T10:00:30.000Z");
				expect(before.map((node) => node.id)).toEqual(["node_a"]);
				const none = await store.listCreatedBefore("2026-01-01T00:00:00.000Z");
				expect(none).toEqual([]);
			} finally {
				await dispose();
			}
		});

		test("finds dependents and deletes nodes", async () => {
			const { store, dispose } = await make();
			try {
				await store.record(baseNode);
				await store.record(childNode("node_b", "node_a"));
				await store.record(childNode("node_c", "node_a"));

				const dependents = await store.dependents("node_a");
				expect(dependents.map((node) => node.id).sort()).toEqual(["node_b", "node_c"]);
				expect(await store.dependents("node_b")).toEqual([]);

				await store.deleteMany(["node_b", "node_c"]);
				expect(await store.dependents("node_a")).toEqual([]);
				await store.delete("node_a");
				expect(await store.get("node_a")).toBeUndefined();

				await expect(store.delete("node_a")).rejects.toBeInstanceOf(Error);
			} finally {
				await dispose();
			}
		});

		test("reports status", async () => {
			const { store, dispose } = await make();
			try {
				expect(await store.status()).toBe(true);
			} finally {
				await dispose();
			}
		});
	});
}

export function vectorStoreContractSuite(
	make: () => Promise<ManagedStore<VectorStore>>,
	namespace: string,
): void {
	describe("vector store contract", () => {
		test("creates collections and returns document references", async () => {
			const { store, dispose } = await make();
			try {
				await store.ensureCollection(`${namespace}_docs`);
				const documents: VectorDocument[] = [
					{ content: "alpha beta", metadata: { kind: "a" } },
					{ content: "gamma delta" },
				];
				const references = await store.addDocuments(`${namespace}_docs`, documents);

				expect(references).toHaveLength(2);
				for (const reference of references) {
					expect(reference.collection).toBe(`${namespace}_docs`);
					expect(reference.documentId.length).toBeGreaterThan(0);
					expect(reference.id).toBe(reference.documentId);
				}
			} finally {
				await dispose();
			}
		});

		test("ranks known matches first and respects nResults", async () => {
			const { store, dispose } = await make();
			try {
				const collection = `${namespace}_search`;
				await store.ensureCollection(collection);
				await store.addDocuments(collection, [
					{ content: "the quarterly revenue report" },
					{ content: "inventory levels in warehouses" },
					{ content: "revenue decreased quarter over quarter" },
				]);

				const result = await store.search(collection, "quarterly revenue", { nResults: 2 });
				expect(result.hits).toHaveLength(2);
				expect(result.hits[0]?.content).toContain("revenue");
				for (const hit of result.hits) {
					expect(typeof hit.score).toBe("number");
				}
			} finally {
				await dispose();
			}
		});

		test("appends to existing collections and rejects unknown collections on search", async () => {
			const { store, dispose } = await make();
			try {
				const collection = `${namespace}_append`;
				await store.ensureCollection(collection);
				await store.addDocuments(collection, [{ content: "first" }]);
				await store.addDocuments(collection, [{ content: "second" }]);
				const result = await store.search(collection, "first", { nResults: 10 });
				expect(result.hits.length).toBeGreaterThanOrEqual(1);

				await expect(store.search(`${namespace}_missing`, "anything", {})).rejects.toBeInstanceOf(Error);
			} finally {
				await dispose();
			}
		});
	});
}
