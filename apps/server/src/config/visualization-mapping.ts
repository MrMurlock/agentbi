/**
 * Visualization Type Mapping
 * 
 * Validates explicit visualization types from configuration and maps them to
 * chart library configurations. No automatic recommendation logic - explicit
 * configuration is required.
 */

import type { VisualizationType, OutputFormat } from "./kpi.schema";

/**
 * Chart library configuration interface
 */
export interface ChartLibraryConfig {
	/** Chart library type (e.g., 'recharts', 'chart.js', 'd3') */
	library: string;
	/** Specific chart type for the library */
	chartType: string;
	/** Configuration options for the chart */
	options: Record<string, unknown>;
	/** Required data fields for this visualization */
	requiredFields: string[];
	/** Optional data fields that enhance the visualization */
	optionalFields?: string[];
}

/**
 * Visualization compatibility with output formats
 */
export interface VisualizationCompatibility {
	/** Output formats that work with this visualization */
	compatibleFormats: OutputFormat[];
	/** Data requirements */
	dataRequirements: {
		/** Minimum number of data points */
		minDataPoints?: number;
		/** Maximum number of data points (for performance) */
		maxDataPoints?: number;
		/** Whether categorical data is required */
		requiresCategories?: boolean;
		/** Whether time series data is required */
		requiresTimeSeries?: boolean;
		/** Whether numerical data is required */
		requiresNumerical?: boolean;
	};
}

/**
 * Visualization type definition
 */
export interface VisualizationTypeDefinition {
	/** Visualization type identifier */
	type: VisualizationType;
	/** Human-readable name */
	name: string;
	/** Description of when to use this visualization */
	description: string;
	/** Compatibility information */
	compatibility: VisualizationCompatibility;
	/** Default chart library configuration */
	defaultConfig: ChartLibraryConfig;
}

/**
 * Supported visualization types and their properties
 */
const VISUALIZATION_TYPES: Record<VisualizationType, VisualizationTypeDefinition> = {
	line: {
		type: "line",
		name: "Line Chart",
		description: "Best for showing trends over time or continuous data",
		compatibility: {
			compatibleFormats: ["timeSeries", "comparison"],
			dataRequirements: {
				minDataPoints: 2,
				requiresTimeSeries: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "LineChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				interpolation: "monotone",
				dots: true,
			},
			requiredFields: ["period", "value"],
			optionalFields: ["category", "metadata"],
		},
	},

	bar: {
		type: "bar",
		name: "Bar Chart",
		description: "Best for comparing values across categories",
		compatibility: {
			compatibleFormats: ["ranking", "breakdown", "comparison"],
			dataRequirements: {
				minDataPoints: 1,
				requiresCategories: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "BarChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				layout: "vertical",
			},
			requiredFields: ["category", "value"],
			optionalFields: ["metadata"],
		},
	},

	grouped_bar: {
		type: "grouped_bar",
		name: "Grouped Bar Chart",
		description: "Best for comparing multiple series across categories",
		compatibility: {
			compatibleFormats: ["comparison", "breakdown"],
			dataRequirements: {
				minDataPoints: 2,
				requiresCategories: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "BarChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				layout: "vertical",
				grouped: true,
			},
			requiredFields: ["category", "series", "value"],
			optionalFields: ["metadata"],
		},
	},

	stacked_bar: {
		type: "stacked_bar",
		name: "Stacked Bar Chart",
		description: "Best for showing composition of categories over time or other dimensions",
		compatibility: {
			compatibleFormats: ["breakdown", "timeSeries"],
			dataRequirements: {
				minDataPoints: 2,
				requiresCategories: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "BarChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				layout: "vertical",
				stacked: true,
			},
			requiredFields: ["category", "series", "value"],
			optionalFields: ["metadata"],
		},
	},

	pie: {
		type: "pie",
		name: "Pie Chart",
		description: "Best for showing part-to-whole relationships with few categories",
		compatibility: {
			compatibleFormats: ["breakdown"],
			dataRequirements: {
				minDataPoints: 2,
				maxDataPoints: 10,
				requiresCategories: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "PieChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				innerRadius: 0,
			},
			requiredFields: ["category", "value"],
			optionalFields: ["metadata"],
		},
	},

	donut: {
		type: "donut",
		name: "Donut Chart",
		description: "Similar to pie chart but with a center focus area",
		compatibility: {
			compatibleFormats: ["breakdown"],
			dataRequirements: {
				minDataPoints: 2,
				maxDataPoints: 10,
				requiresCategories: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "PieChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				innerRadius: 0.5,
			},
			requiredFields: ["category", "value"],
			optionalFields: ["metadata"],
		},
	},

	histogram: {
		type: "histogram",
		name: "Histogram",
		description: "Best for showing distribution of a single variable",
		compatibility: {
			compatibleFormats: ["distribution"],
			dataRequirements: {
				minDataPoints: 5,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "AreaChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				bins: 20,
			},
			requiredFields: ["value"],
			optionalFields: ["category", "metadata"],
		},
	},

	heatmap: {
		type: "heatmap",
		name: "Heatmap",
		description: "Best for showing matrix data with color-coded values",
		compatibility: {
			compatibleFormats: ["matrix", "breakdown"],
			dataRequirements: {
				minDataPoints: 4,
				requiresCategories: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "CustomHeatmap",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				colorScale: "sequential",
			},
			requiredFields: ["x_category", "y_category", "value"],
			optionalFields: ["metadata"],
		},
	},

	scatter: {
		type: "scatter",
		name: "Scatter Plot",
		description: "Best for showing correlation between two numerical variables",
		compatibility: {
			compatibleFormats: ["distribution", "comparison"],
			dataRequirements: {
				minDataPoints: 2,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "ScatterChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
			},
			requiredFields: ["x_value", "y_value"],
			optionalFields: ["category", "size", "metadata"],
		},
	},

	table: {
		type: "table",
		name: "Table",
		description: "Best for detailed data display and rankings",
		compatibility: {
			compatibleFormats: ["table", "ranking", "breakdown"],
			dataRequirements: {
				minDataPoints: 1,
			},
		},
		defaultConfig: {
			library: "custom",
			chartType: "Table",
			options: {
				sortable: true,
				paginated: true,
				pageSize: 10,
			},
			requiredFields: [],
			optionalFields: [],
		},
	},

	card: {
		type: "card",
		name: "KPI Card",
		description: "Best for displaying single values with context",
		compatibility: {
			compatibleFormats: ["value", "comparison"],
			dataRequirements: {
				minDataPoints: 1,
				maxDataPoints: 2,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "custom",
			chartType: "KPICard",
			options: {
				showTrend: true,
				showTarget: true,
				showSparkline: true,
			},
			requiredFields: ["value"],
			optionalFields: ["previous_value", "target", "trend"],
		},
	},

	area: {
		type: "area",
		name: "Area Chart",
		description: "Similar to line chart but with filled area under the line",
		compatibility: {
			compatibleFormats: ["timeSeries", "distribution"],
			dataRequirements: {
				minDataPoints: 2,
				requiresTimeSeries: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "AreaChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				fillOpacity: 0.6,
			},
			requiredFields: ["period", "value"],
			optionalFields: ["category", "metadata"],
		},
	},

	gauge: {
		type: "gauge",
		name: "Gauge Chart",
		description: "Best for showing progress towards a target or range indicators",
		compatibility: {
			compatibleFormats: ["value", "comparison"],
			dataRequirements: {
				minDataPoints: 1,
				maxDataPoints: 1,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "RadialBarChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				showLabels: true,
			},
			requiredFields: ["value"],
			optionalFields: ["min", "max", "target", "thresholds"],
		},
	},

	treemap: {
		type: "treemap",
		name: "Treemap",
		description: "Best for showing hierarchical data with nested rectangles",
		compatibility: {
			compatibleFormats: ["breakdown", "ranking"],
			dataRequirements: {
				minDataPoints: 2,
				requiresCategories: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "recharts",
			chartType: "TreemapChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
			},
			requiredFields: ["category", "value", "parent"],
			optionalFields: ["metadata"],
		},
	},

	waterfall: {
		type: "waterfall",
		name: "Waterfall Chart",
		description: "Best for showing sequential changes and cumulative effects",
		compatibility: {
			compatibleFormats: ["comparison", "breakdown"],
			dataRequirements: {
				minDataPoints: 3,
				requiresCategories: true,
				requiresNumerical: true,
			},
		},
		defaultConfig: {
			library: "custom",
			chartType: "WaterfallChart",
			options: {
				responsive: true,
				maintainAspectRatio: false,
				showConnectingLines: true,
			},
			requiredFields: ["category", "value", "type"],
			optionalFields: ["metadata"],
		},
	},
};

/**
 * Visualization validator class
 */
export class VisualizationValidator {
	/**
	 * Validate that a visualization type is supported
	 */
	static isValidVisualizationType(type: string): type is VisualizationType {
		return type in VISUALIZATION_TYPES;
	}

	/**
	 * Validate compatibility between visualization type and output format
	 */
	static validateCompatibility(
		visualizationType: VisualizationType,
		outputFormat: OutputFormat,
	): { valid: boolean; errors: string[] } {
		const errors: string[] = [];

		if (!this.isValidVisualizationType(visualizationType)) {
			errors.push(`Unsupported visualization type: ${visualizationType}`);
			return { valid: false, errors };
		}

		const visualization = VISUALIZATION_TYPES[visualizationType];
		const isCompatible = visualization.compatibility.compatibleFormats.includes(outputFormat);

		if (!isCompatible) {
			errors.push(
				`Visualization type '${visualizationType}' is not compatible with output format '${outputFormat}'. ` +
					`Compatible formats: ${visualization.compatibility.compatibleFormats.join(", ")}`,
			);
		}

		return { valid: errors.length === 0, errors };
	}

	/**
	 * Get visualization type definition
	 */
	static getVisualizationDefinition(
		visualizationType: VisualizationType,
	): VisualizationTypeDefinition {
		if (!this.isValidVisualizationType(visualizationType)) {
			throw new Error(`Unsupported visualization type: ${visualizationType}`);
		}
		return VISUALIZATION_TYPES[visualizationType];
	}

	/**
	 * Get chart library configuration for a visualization type
	 */
	static getChartConfig(
		visualizationType: VisualizationType,
		customOptions?: Record<string, unknown>,
	): ChartLibraryConfig {
		const definition = this.getVisualizationDefinition(visualizationType);
		
		return {
			...definition.defaultConfig,
			options: {
				...definition.defaultConfig.options,
				...customOptions,
			},
		};
	}

	/**
	 * Get all supported visualization types
	 */
	static getSupportedVisualizationTypes(): VisualizationType[] {
		return Object.keys(VISUALIZATION_TYPES) as VisualizationType[];
	}

	/**
	 * Get visualization types compatible with a specific output format
	 */
	static getCompatibleVisualizations(outputFormat: OutputFormat): VisualizationType[] {
		return this.getSupportedVisualizationTypes().filter((type) => {
			const definition = VISUALIZATION_TYPES[type];
			return definition.compatibility.compatibleFormats.includes(outputFormat);
		});
	}

	/**
	 * Validate data requirements for a visualization
	 */
	static validateDataRequirements(
		visualizationType: VisualizationType,
		dataPoints: number,
		hasCategories: boolean,
		hasTimeSeries: boolean,
		hasNumerical: boolean,
	): { valid: boolean; errors: string[] } {
		const errors: string[] = [];
		const definition = this.getVisualizationDefinition(visualizationType);
		const reqs = definition.compatibility.dataRequirements;

		if (reqs.minDataPoints && dataPoints < reqs.minDataPoints) {
			errors.push(
				`Insufficient data points: ${dataPoints} (minimum: ${reqs.minDataPoints})`,
			);
		}

		if (reqs.maxDataPoints && dataPoints > reqs.maxDataPoints) {
			errors.push(
				`Too many data points: ${dataPoints} (maximum: ${reqs.maxDataPoints})`,
			);
		}

		if (reqs.requiresCategories && !hasCategories) {
			errors.push("Categorical data required for this visualization type");
		}

		if (reqs.requiresTimeSeries && !hasTimeSeries) {
			errors.push("Time series data required for this visualization type");
		}

		if (reqs.requiresNumerical && !hasNumerical) {
			errors.push("Numerical data required for this visualization type");
		}

		return { valid: errors.length === 0, errors };
	}
}

/**
 * Get visualization mapping utilities
 */
export class VisualizationMapper {
	/**
	 * Map a KPI's output format to recommended visualization types
	 * Note: This doesn't recommend - it lists compatible options
	 */
	static getCompatibleVisualizationsForFormat(
		outputFormat: OutputFormat,
	): VisualizationType[] {
		return VisualizationValidator.getCompatibleVisualizations(outputFormat);
	}

	/**
	 * Validate a complete KPI visualization configuration
	 */
	static validateKPIVisualization(
		visualizationType: VisualizationType,
		outputFormat: OutputFormat,
	): { valid: boolean; errors: string[]; warnings: string[] } {
		const errors: string[] = [];
		const warnings: string[] = [];

		// Validate basic compatibility
		const compatibilityResult = VisualizationValidator.validateCompatibility(
			visualizationType,
			outputFormat,
		);
		if (!compatibilityResult.valid) {
			errors.push(...compatibilityResult.errors);
		}

		// Check for potentially suboptimal choices
		const compatibleVisualizations = VisualizationValidator.getCompatibleVisualizations(outputFormat);
		if (compatibleVisualizations.length > 1) {
			const definition = VisualizationValidator.getVisualizationDefinition(visualizationType);
			warnings.push(
				`Multiple visualization types are compatible with '${outputFormat}'. ` +
					`Selected: '${visualizationType}' - ${definition.description}`,
			);
		}

		return { valid: errors.length === 0, errors, warnings };
	}

	/**
	 * Get complete configuration for a visualization
	 */
	static getVisualizationConfiguration(
		visualizationType: VisualizationType,
		customOptions?: Record<string, unknown>,
	): {
		definition: VisualizationTypeDefinition;
		chartConfig: ChartLibraryConfig;
	} {
		const definition = VisualizationValidator.getVisualizationDefinition(visualizationType);
		const chartConfig = VisualizationValidator.getChartConfig(visualizationType, customOptions);

		return { definition, chartConfig };
	}
}