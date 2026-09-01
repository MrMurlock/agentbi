import type { DatasetReference } from "@/types";

export class ReferenceManager {
	private references: Map<string, DatasetReference> = new Map();
	private agentIndex: Map<string, Set<string>> = new Map(); // agentId -> reference IDs
	private operationIndex: Map<string, Set<string>> = new Map(); // operationId -> reference IDs
	private tempViewMapping: Map<string, string> = new Map(); // reference ID -> temp view name

	createReference(agentId: string, operationId: string, schema: { name: string; type: string }[], rowCount: number, tempViewName?: string): DatasetReference {
		const id = this.generateUUID();
		const reference: DatasetReference = {
			id,
			agentId,
			operationId,
			source: "duckdb",
			schema,
			rowCount,
		};

		this.references.set(id, reference);

		// Index by agentId
		if (!this.agentIndex.has(agentId)) {
			this.agentIndex.set(agentId, new Set());
		}
		this.agentIndex.get(agentId)!.add(id);

		// Index by operationId
		if (!this.operationIndex.has(operationId)) {
			this.operationIndex.set(operationId, new Set());
		}
		this.operationIndex.get(operationId)!.add(id);

		// Store temp view mapping if provided
		if (tempViewName) {
			this.tempViewMapping.set(id, tempViewName);
		}

		return reference;
	}

	getReference(id: string): DatasetReference | null {
		return this.references.get(id) || null;
	}

	findReferencesByAgent(agentId: string): DatasetReference[] {
		const ids = this.agentIndex.get(agentId);
		if (!ids) return [];

		return Array.from(ids)
			.map(id => this.references.get(id))
			.filter((ref): ref is DatasetReference => ref !== undefined);
	}

	findReferencesByOperation(operationId: string): DatasetReference[] {
		const ids = this.operationIndex.get(operationId);
		if (!ids) return [];

		return Array.from(ids)
			.map(id => this.references.get(id))
			.filter((ref): ref is DatasetReference => ref !== undefined);
	}

	findReferencesByAgentAndOperation(agentId: string, operationId: string): DatasetReference[] {
		const agentIds = this.agentIndex.get(agentId);
		const operationIds = this.operationIndex.get(operationId);

		if (!agentIds || !operationIds) return [];

		const intersection = new Set([...agentIds].filter(id => operationIds.has(id)));

		return Array.from(intersection)
			.map(id => this.references.get(id))
			.filter((ref): ref is DatasetReference => ref !== undefined);
	}

	getTempViewName(referenceId: string): string | null {
		return this.tempViewMapping.get(referenceId) || null;
	}

	deleteReference(id: string): void {
		const reference = this.references.get(id);
		if (!reference) return;

		// Remove from indexes
		this.agentIndex.get(reference.agentId)?.delete(id);
		this.operationIndex.get(reference.operationId)?.delete(id);
		this.tempViewMapping.delete(id);

		// Remove reference
		this.references.delete(id);
	}

	deleteReferencesByAgent(agentId: string): void {
		const references = this.findReferencesByAgent(agentId);
		references.forEach(ref => this.deleteReference(ref.id));
	}

	deleteReferencesByOperation(operationId: string): void {
		const references = this.findReferencesByOperation(operationId);
		references.forEach(ref => this.deleteReference(ref.id));
	}

	cleanup(): void {
		this.references.clear();
		this.agentIndex.clear();
		this.operationIndex.clear();
		this.tempViewMapping.clear();
	}

	getReferenceCount(): number {
		return this.references.size;
	}

	private generateUUID(): string {
		return `ref_${Date.now()}_${Math.random().toString(36).substring(2, 15)}`;
	}
}