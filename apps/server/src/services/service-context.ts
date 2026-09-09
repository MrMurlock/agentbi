/**
 * Service Context
 * 
 * Centralized context for managing service instances and providing access to them.
 * This acts as the main entry point for service access across the application.
 */

import { DataIntegrationFactory } from "./data-integration-factory";
import { DataIntegration } from "data-integration";
import type { ConfigOverrides } from "data-integration";

/**
 * Service context for managing application services
 */
export class ServiceContext {
	private static dataIntegrationService: DataIntegration | null = null;
	private static initialized = false;

	/**
	 * Initialize all services
	 * @param config Optional configuration for data-integration service
	 */
	static async initialize(config?: ConfigOverrides): Promise<void> {
		if (this.initialized) {
			console.warn("ServiceContext already initialized");
			return;
		}

		try {
			// Initialize data-integration service
			this.dataIntegrationService = await DataIntegrationFactory.createInstance(config);

			this.initialized = true;
			console.log("ServiceContext initialized successfully");
		} catch (error) {
			console.error("Failed to initialize ServiceContext:", error);
			throw error;
		}
	}

	/**
	 * Get the DataIntegration instance
	 * @throws Error if services haven't been initialized
	 * @returns DataIntegration instance
	 */
	static getDataIntegration(): DataIntegration {
		if (!this.initialized || !this.dataIntegrationService) {
			throw new Error(
				"ServiceContext not initialized. Call initialize() first.",
			);
		}
		return this.dataIntegrationService;
	}

	/**
	 * Check if services have been initialized
	 * @returns true if services are initialized
	 */
	static isInitialized(): boolean {
		return this.initialized;
	}

	/**
	 * Perform health check on all services
	 * @returns Health check results
	 */
	static async healthCheck(): Promise<{
		dataIntegration: boolean;
		overall: boolean;
	}> {
		if (!this.initialized) {
			return {
				dataIntegration: false,
				overall: false,
			};
		}

		try {
			const health = await this.dataIntegrationService!.healthCheck();
			return {
				dataIntegration: health.overall,
				overall: health.overall,
			};
		} catch (error) {
			console.error("Health check failed:", error);
			return {
				dataIntegration: false,
				overall: false,
			};
		}
	}

	/**
	 * Shutdown all services gracefully
	 */
	static async shutdown(): Promise<void> {
		if (!this.initialized) {
			return;
		}

		try {
			console.log("Shutting down ServiceContext...");

			// Close data-integration service
			await DataIntegrationFactory.closeInstance();
			this.dataIntegrationService = null;

			this.initialized = false;
			console.log("ServiceContext shutdown complete");
		} catch (error) {
			console.error("Error during ServiceContext shutdown:", error);
			throw error;
		}
	}

	/**
	 * Reset the service context (useful for testing)
	 * This will shutdown services and clear all state
	 */
	static async reset(): Promise<void> {
		await this.shutdown();
		// Force cleanup
		this.dataIntegrationService = null;
		this.initialized = false;
	}
}