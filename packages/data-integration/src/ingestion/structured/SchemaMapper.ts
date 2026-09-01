export class SchemaMapper {
	private customMappings: Record<string, Record<string, string>>;

	constructor(customMappings?: Record<string, Record<string, string>>) {
		this.customMappings = customMappings || {};
	}

	mapData(
		tableName: string,
		data: Record<string, unknown>[],
		additionalCustomMapping?: Record<string, string>,
	): Record<string, unknown>[] {
		// Start with custom mappings for this table
		const mapping = { ...this.customMappings[tableName], ...additionalCustomMapping };

		// If no custom mapping provided, use automatic mapping (identity)
		if (Object.keys(mapping).length === 0 && data.length > 0) {
			return this.mapDataAutomatically(data);
		}

		return data.map(row => {
			const mappedRow: Record<string, unknown> = {};

			for (const [sourceColumn, targetColumn] of Object.entries(mapping)) {
				if (sourceColumn in row) {
					mappedRow[targetColumn] = this.transformValue(row[sourceColumn]);
				}
			}

			return mappedRow;
		});
	}

	private mapDataAutomatically(data: Record<string, unknown>[]): Record<string, unknown>[] {
		return data.map(row => {
			const mappedRow: Record<string, unknown> = {};
			
			for (const [column, value] of Object.entries(row)) {
				// Normalize column name (optional - could add snake_case to camelCase conversion)
				const normalizedColumn = this.normalizeColumnName(column);
				mappedRow[normalizedColumn] = this.transformValue(value);
			}

			return mappedRow;
		});
	}

	private normalizeColumnName(column: string): string {
		// Convert column names to snake_case (optional customization)
		return column
			.toString()
			.toLowerCase()
			.replace(/\s+/g, '_')
			.replace(/[^a-z0-9_]/g, '_');
	}

	transformValue(value: unknown): unknown {
		if (value === null || value === undefined) {
			return null;
		}

		if (typeof value === "string") {
			const trimmed = value.trim();
			
			if (trimmed === "") {
				return null;
			}

			const num = Number(trimmed);
			if (!isNaN(num)) {
				return num;
			}

			if (trimmed.toLowerCase() === "true") {
				return true;
			}
			if (trimmed.toLowerCase() === "false") {
				return false;
			}

			return trimmed;
		}

		return value;
	}

	generateTableSchema(tableName: string, sampleData: Record<string, unknown>): string {
		const columns = Object.keys(sampleData).map(column => {
			const value = sampleData[column];
			const duckdbType = this.inferDuckDBType(value);
			return `    ${column} ${duckdbType}`;
		}).join(",\n");

		return `CREATE TABLE IF NOT EXISTS ${tableName} (\n${columns}\n);`;
	}

	private inferDuckDBType(value: unknown): string {
		if (value === null || value === undefined) {
			return "VARCHAR";
		}

		switch (typeof value) {
			case "number":
				return Number.isInteger(value) ? "INTEGER" : "DOUBLE";
			case "boolean":
				return "BOOLEAN";
			case "string":
				if (this.isDateString(value)) {
					return "TIMESTAMP";
				}
				return "VARCHAR";
			default:
				return "VARCHAR";
		}
	}

	private isDateString(value: string): boolean {
		const datePatterns = [
			/^\d{4}-\d{2}-\d{2}$/,
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/,
			/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
		];

		return datePatterns.some(pattern => pattern.test(value));
	}

	addMapping(tableName: string, mapping: Record<string, string>): void {
		if (!this.customMappings[tableName]) {
			this.customMappings[tableName] = {};
		}
		Object.assign(this.customMappings[tableName], mapping);
	}

	inferSchemaFromData(data: Record<string, unknown>[]): {
		columns: { name: string; type: string }[];
		sampleRow: Record<string, unknown>;
	} {
		if (data.length === 0) {
			return { columns: [], sampleRow: {} };
		}

		const sampleRow = data[0];
		const columns = Object.keys(sampleRow).map(key => ({
			name: key,
			type: this.inferDuckDBType(sampleRow[key]),
		}));

		return { columns, sampleRow };
	}
}