/**
 * KPI Result Formatter
 * 
 * Formats query results according to KPI output types and includes metadata.
 * Handles different output formats and unit formatting.
 */

import type { KPIDefinition, OutputFormat } from "../config/kpi.schema";

/**
 * Formatted KPI result structure
 */
export interface FormattedKPIResult {
	/** The KPI ID */
	kpiId: string;
	/** The KPI name */
	kpiName: string;
	/** The KPI description */
	kpiDescription: string;
	/** The formatted data */
	data: unknown;
	/** Output format type */
	outputFormat: OutputFormat;
	/** Visualization type */
	visualizationType: string;
	/** Unit of measurement */
	unit?: string;
	/** Whether higher values are better */
	higherIsBetter?: boolean;
	/** Execution metadata */
	metadata: {
		/** Row count */
		rowCount: number;
		/** Column count */
		columnCount: number;
		/** Execution timestamp */
		timestamp: string;
		/** Processing time in milliseconds */
		processingTimeMs: number;
	};
}

/**
 * Time series data structure
 */
export interface TimeSeriesData {
	/** Period labels */
	periods: string[];
	/** Values corresponding to periods */
	values: number[];
	/** Additional metadata per period */
	metadata?: Record<string, unknown>[];
}

/**
 * Ranking data structure
 */
export interface RankingData {
	/** Ranked items */
	items: Array<{
		/** Item label */
		label: string;
		/** Item value */
		value: number;
		/** Rank position */
		rank: number;
		/** Additional metadata */
		metadata?: Record<string, unknown>;
	}>;
}

/**
 * Distribution data structure
 */
export interface DistributionData {
	/** Statistical summary */
	summary: {
		/** Mean value */
		mean?: number;
		/** Median value */
		median?: number;
		/** Standard deviation */
		stddev?: number;
		/** Minimum value */
		min?: number;
		/** Maximum value */
		max?: number;
		/** Count */
		count: number;
	};
	/** Distribution bins */
	bins?: Array<{
		/** Bin label */
		label: string;
		/** Bin value */
		value: number;
		/** Bin count */
		count: number;
	}>;
}

/**
 * Comparison data structure
 */
export interface ComparisonData {
	/** Current period data */
	current: {
		label: string;
		value: number;
	};
	/** Previous period data */
	previous: {
		label: string;
		value: number;
	};
	/** Change data */
	change: {
		/** Absolute change */
		absolute: number;
		/** Percentage change */
		percentage: number;
		/** Direction */
		direction: "up" | "down" | "neutral";
	};
}

/**
 * Breakdown data structure
 */
export interface BreakdownData {
	/** Total value */
	total: number;
	/** Categories */
	categories: Array<{
		/** Category label */
		label: string;
		/** Category value */
		value: number;
		/** Percentage of total */
		percentage: number;
		/** Additional metadata */
		metadata?: Record<string, unknown>;
	}>;
}

/**
 * Matrix data structure
 */
export interface MatrixData {
	/** Row labels */
	rows: string[];
	/** Column labels */
	columns: string[];
	/** Data matrix (rows x columns) */
	data: number[][];
}

/**
 * KPI result formatter class
 */
export class KPIResultFormatter {
	/**
	 * Format query results according to KPI output type
	 * @param data Raw query results from DuckDB
	 * @param kpi KPI definition
	 * @returns Formatted KPI result
	 */
	formatResult(data: Record<string, unknown>[], kpi: KPIDefinition): FormattedKPIResult {
		const startTime = Date.now();

		let formattedData: unknown;
		switch (kpi.outputFormat) {
			case "value":
				formattedData = this.formatValue(data);
				break;
			case "timeSeries":
				formattedData = this.formatTimeSeries(data, kpi);
				break;
			case "ranking":
				formattedData = this.formatRanking(data, kpi);
				break;
			case "distribution":
				formattedData = this.formatDistribution(data, kpi);
				break;
			case "breakdown":
				formattedData = this.formatBreakdown(data, kpi);
				break;
			case "comparison":
				formattedData = this.formatComparison(data, kpi);
				break;
			case "matrix":
				formattedData = this.formatMatrix(data, kpi);
				break;
			case "table":
				formattedData = this.formatTable(data);
				break;
			default:
				formattedData = data;
		}

		const processingTime = Date.now() - startTime;

		return {
			kpiId: kpi.id,
			kpiName: kpi.name,
			kpiDescription: kpi.description,
			data: formattedData,
			outputFormat: kpi.outputFormat,
			visualizationType: kpi.visualizationType,
			unit: kpi.unit,
			higherIsBetter: kpi.higherIsBetter,
			metadata: {
				rowCount: data.length,
				columnCount: data.length > 0 ? Object.keys(data[0]).length : 0,
				timestamp: new Date().toISOString(),
				processingTimeMs: processingTime,
			},
		};
	}

	/**
	 * Format as single value
	 */
	private formatValue(data: Record<string, unknown>[]): number | null {
		if (data.length === 0) {
			return null;
		}

		// Get the first numeric value from the first row
		const firstRow = data[0];
		for (const value of Object.values(firstRow)) {
			if (typeof value === "number") {
				return value;
			}
		}

		return null;
	}

	/**
	 * Format as time series
	 */
	private formatTimeSeries(data: Record<string, unknown>[], kpi: KPIDefinition): TimeSeriesData {
		// Try to identify period and value columns
		const periodField = this.findField(data[0], ["period", "date", "time", "created_at"]);
		const valueField = this.findField(data[0], ["value", "revenue", "count", "total", "amount"]);

		if (!periodField || !valueField) {
			// Fallback: use first column as period, second as value
			const keys = Object.keys(data[0]);
			return {
				periods: data.map((row) => String(row[keys[0]] || "")),
				values: data.map((row) => Number(row[keys[1]] || 0)),
			};
		}

		return {
			periods: data.map((row) => String(row[periodField] || "")),
			values: data.map((row) => Number(row[valueField] || 0)),
			metadata: data.map((row) => {
				const { [periodField]: _, [valueField]: __, ...rest } = row;
				return rest;
			}),
		};
	}

	/**
	 * Format as ranking
	 */
	private formatRanking(data: Record<string, unknown>[], kpi: KPIDefinition): RankingData {
		// Try to identify label and value columns
		const labelField = this.findField(data[0], ["name", "label", "category", "product", "supplier"]);
		const valueField = this.findField(data[0], ["value", "count", "total", "amount", "rate"]);

		if (!labelField || !valueField) {
			// Fallback: use first column as label, second as value
			const keys = Object.keys(data[0]);
			return this.createRanking(data, keys[0], keys[1]);
		}

		return this.createRanking(data, labelField, valueField);
	}

	/**
	 * Create ranking data from specified fields
	 */
	private createRanking(
		data: Record<string, unknown>[],
		labelField: string,
		valueField: string,
	): RankingData {
		const items = data
			.map((row, index) => ({
				label: String(row[labelField] || ""),
				value: Number(row[valueField] || 0),
				rank: index + 1,
				metadata: this.getMetadata(row, [labelField, valueField]),
			}))
			.sort((a, b) => b.value - a.value) // Sort descending
			.map((item, index) => ({ ...item, rank: index + 1 })); // Re-rank after sorting

		return { items };
	}

	/**
	 * Format as distribution
	 */
	private formatDistribution(data: Record<string, unknown>[], kpi: KPIDefinition): DistributionData {
		// Calculate statistical summary
		const numericValues = this.extractNumericValues(data);

		if (numericValues.length === 0) {
			return {
				summary: {
					count: 0,
				},
			};
		}

		const sorted = [...numericValues].sort((a, b) => a - b);
		const sum = sorted.reduce((acc, val) => acc + val, 0);
		const mean = sum / sorted.length;
		const median = this.calculateMedian(sorted);
		const min = sorted[0];
		const max = sorted[sorted.length - 1];
		const variance = sorted.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) / sorted.length;
		const stddev = Math.sqrt(variance);

		return {
			summary: {
				mean,
				median,
				stddev,
				min,
				max,
				count: sorted.length,
			},
		};
	}

	/**
	 * Format as breakdown
	 */
	private formatBreakdown(data: Record<string, unknown>[], kpi: KPIDefinition): BreakdownData {
		// Try to identify category and value columns
		const categoryField = this.findField(data[0], ["category", "name", "label", "type"]);
		const valueField = this.findField(data[0], ["value", "count", "total", "amount"]);

		if (!categoryField || !valueField) {
			// Fallback: use first column as category, second as value
			const keys = Object.keys(data[0]);
			return this.createBreakdown(data, keys[0], keys[1]);
		}

		return this.createBreakdown(data, categoryField, valueField);
	}

	/**
	 * Create breakdown data from specified fields
	 */
	private createBreakdown(
		data: Record<string, unknown>[],
		categoryField: string,
		valueField: string,
	): BreakdownData {
		const categories = data.map((row) => ({
			label: String(row[categoryField] || ""),
			value: Number(row[valueField] || 0),
			metadata: this.getMetadata(row, [categoryField, valueField]),
		}));

		const total = categories.reduce((sum, cat) => sum + cat.value, 0);

		return {
			total,
			categories: categories.map((cat) => ({
				...cat,
				percentage: total > 0 ? (cat.value / total) * 100 : 0,
			})),
		};
	}

	/**
	 * Format as comparison
	 */
	private formatComparison(data: Record<string, unknown>[], kpi: KPIDefinition): ComparisonData {
		if (data.length === 0) {
			throw new Error("Comparison format requires at least 1 data row");
		}

		// Try to identify value columns for current and previous periods
		const currentValueField = this.findField(data[0], [
			"current_value",
			"current_revenue",
			"current",
			"value",
		]);
		const previousValueField = this.findField(data[0], [
			"previous_value",
			"previous_revenue",
			"previous",
		]);

		if (!currentValueField || !previousValueField) {
			// Fallback: use first numeric field as current, second as previous
			const numericFields = this.getNumericFields(data[0]);
			if (numericFields.length < 2) {
				throw new Error("Comparison format requires at least 2 numeric fields");
			}
			return this.createComparison(data, numericFields[0], numericFields[1]);
		}

		return this.createComparison(data, currentValueField, previousValueField);
	}

	/**
	 * Create comparison data from specified fields
	 */
	private createComparison(
		data: Record<string, unknown>[],
		currentField: string,
		previousField: string,
	): ComparisonData {
		const current = Number(data[0][currentField] || 0);
		const previous = Number(data[0][previousField] || 0);

		const absolute = current - previous;
		const percentage = previous > 0 ? (absolute / previous) * 100 : 0;
		const direction = absolute > 0 ? "up" : absolute < 0 ? "down" : "neutral";

		return {
			current: {
				label: "Current",
				value: current,
			},
			previous: {
				label: "Previous",
				value: previous,
			},
			change: {
				absolute,
				percentage,
				direction,
			},
		};
	}

	/**
	 * Format as matrix
	 */
	private formatMatrix(data: Record<string, unknown>[], kpi: KPIDefinition): MatrixData {
		if (data.length === 0) {
			return {
				rows: [],
				columns: [],
				data: [],
			};
		}

		// Assume first column is row labels, remaining columns are data
		const keys = Object.keys(data[0]);
		const rowLabels = data.map((row) => String(row[keys[0]] || ""));
		const columnLabels = keys.slice(1);
		const matrixData = data.map((row) =>
			columnLabels.map((col) => Number(row[col] || 0)),
		);

		return {
			rows: rowLabels,
			columns: columnLabels,
			data: matrixData,
		};
	}

	/**
	 * Format as table (raw data)
	 */
	private formatTable(data: Record<string, unknown>[]): Record<string, unknown>[] {
		return data;
	}

	/**
	 * Find a field by possible names
	 */
	private findField(row: Record<string, unknown>, possibleNames: string[]): string | undefined {
		const lowerKeys = Object.keys(row).map((k) => k.toLowerCase());
		for (const name of possibleNames) {
			const index = lowerKeys.indexOf(name.toLowerCase());
			if (index !== -1) {
				return Object.keys(row)[index];
			}
		}
		return undefined;
	}

	/**
	 * Get numeric field names from a row
	 */
	private getNumericFields(row: Record<string, unknown>): string[] {
		return Object.keys(row).filter((key) => typeof row[key] === "number");
	}

	/**
	 * Extract all numeric values from data
	 */
	private extractNumericValues(data: Record<string, unknown>[]): number[] {
		const values: number[] = [];
		for (const row of data) {
			for (const value of Object.values(row)) {
				if (typeof value === "number") {
					values.push(value);
				}
			}
		}
		return values;
	}

	/**
	 * Calculate median of sorted array
	 */
	private calculateMedian(sorted: number[]): number {
		const mid = Math.floor(sorted.length / 2);
		if (sorted.length % 2 === 0) {
			return (sorted[mid - 1] + sorted[mid]) / 2;
		}
		return sorted[mid];
	}

	/**
	 * Get metadata excluding specified fields
	 */
	private getMetadata(row: Record<string, unknown>, excludeFields: string[]): Record<string, unknown> {
		const metadata: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(row)) {
			if (!excludeFields.includes(key)) {
				metadata[key] = value;
			}
		}
		return metadata;
	}

	/**
	 * Format a value with unit
	 */
	formatValueWithUnit(value: number, unit?: string): string {
		if (unit === "$") {
			return `$${value.toLocaleString()}`;
		}
		if (unit === "%") {
			return `${value.toFixed(2)}%`;
		}
		if (unit) {
			return `${value.toLocaleString()} ${unit}`;
		}
		return value.toLocaleString();
	}
}

/**
 * Create a KPI result formatter instance
 */
export function createKPIResultFormatter(): KPIResultFormatter {
	return new KPIResultFormatter();
}
