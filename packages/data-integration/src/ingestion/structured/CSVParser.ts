import type { StructuredSource } from "@/types";

export class CSVParser {
	async parse(source: StructuredSource): Promise<Record<string, unknown>[]> {
		let content: string;

		if (source.content) {
			content = Buffer.isBuffer(source.content) 
				? source.content.toString("utf-8") 
				: source.content;
		} else {
			const file = globalThis.Bun.file(source.path);
			content = await file.text();
		}

		return this.parseCSV(content);
	}

	public parseCSV(content: string): Record<string, unknown>[] {
		const lines = content.split("\n").filter(line => line.trim());
		
		if (lines.length === 0) {
			return [];
		}

		const headers = this.parseLine(lines[0]);
		const result: Record<string, unknown>[] = [];

		for (let i = 1; i < lines.length; i++) {
			const values = this.parseLine(lines[i]);
			const row: Record<string, unknown> = {};

			headers.forEach((header, index) => {
				row[header] = this.parseValue(values[index]);
			});

			result.push(row);
		}

		return result;
	}

	private parseLine(line: string): string[] {
		const result: string[] = [];
		let current = "";
		let inQuotes = false;

		for (let i = 0; i < line.length; i++) {
			const char = line[i];

			if (char === '"') {
				if (inQuotes && line[i + 1] === '"') {
					current += '"';
					i++;
				} else {
					inQuotes = !inQuotes;
				}
			} else if (char === "," && !inQuotes) {
				result.push(current.trim());
				current = "";
			} else {
				current += char;
			}
		}

		result.push(current.trim());
		return result;
	}

	private parseValue(value: string): unknown {
		if (value === "" || value === null || value === undefined) {
			return null;
		}

		const trimmed = value.trim();

		if (trimmed.toLowerCase() === "true") {
			return true;
		}
		if (trimmed.toLowerCase() === "false") {
			return false;
		}

		const num = Number(trimmed);
		if (!isNaN(num)) {
			return num;
		}

		return trimmed;
	}

	async getStructure(source: StructuredSource): Promise<{
		columns: string[];
		rowCount: number;
	}> {
		const data = await this.parse(source);
		
		if (data.length === 0) {
			return { columns: [], rowCount: 0 };
		}

		const columns = Object.keys(data[0]);
		return { columns, rowCount: data.length };
	}
}