/**
 * Service Context
 * 
 * Centralized context for managing service instances and providing access to them.
 * This acts as the main entry point for service access across the application.
 */

import { DataIntegrationFactory } from "./data-integration-factory";
import { DataIntegrationService } from "data-integration";
import type { DatasetOperations, DocumentOperations } from "data-integration";
import type { Config } from "data-integration";

/**
 * Service context for managing application services
 */
export class ServiceContext {
	private static dataIntegrationService: DataIntegrationService | null = null;
	private static initialized = false;

	/**
	 * Initialize all services
	 * @param config Optional configuration for data-integration service
	 */
	static async initialize(config?: Partial<Config>): Promise<void> {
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
	 * Get the DataIntegrationService instance
	 * @throws Error if services haven't been initialized
	 * @returns DataIntegrationService instance
	 */
	static getDataIntegration(): DataIntegrationService {
		if (!this.initialized || !this.dataIntegrationService) {
			throw new Error(
				"ServiceContext not initialized. Call initialize() first.",
			);
		}
		return this.dataIntegrationService;
	}

	/**
	 * Get DatasetOperations from data-integration service
	 * @throws Error if services haven't been initialized
	 * @returns DatasetOperations instance
	 */
	static getDatasetOperations(): DatasetOperations {
		const service = this.getDataIntegration();
		return service.getDatasetOperations();
	}

	/**
	 * Get DocumentOperations from data-integration service
	 * @throws Error if services haven't been initialized
	 * @returns DocumentOperations instance
	 */
	static getDocumentOperations(): DocumentOperations {
		const service = this.getDataIntegration();
		return service.getDocumentOperations();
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