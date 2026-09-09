import type { StructuredSource, StructuredSourceType } from "./types";
import { OperationError } from "./errors";

export interface StructuredParser {
	readonly sourceTypes: readonly StructuredSourceType[];
	parse(source: StructuredSource): Promise<Record<string, unknown>[]>;
	sheets?(source: StructuredSource): Promise<string[]>;
}

export class ParserRegistry {
	private parsers = new Map<StructuredSourceType, StructuredParser>();

	register(parser: StructuredParser): void {
		for (const sourceType of parser.sourceTypes) {
			this.parsers.set(sourceType, parser);
		}
	}

	get(type: StructuredSourceType): StructuredParser {
		const parser = this.parsers.get(type);
		if (!parser) {
			throw new OperationError(`No parser registered for source type "${type}"`);
		}
		return parser;
	}

	has(type: StructuredSourceType): boolean {
		return this.parsers.has(type);
	}
}
