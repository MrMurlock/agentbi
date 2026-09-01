/**
 * Data-Integration Service Factory
 * 
 * Factory for creating and managing the DataIntegrationService singleton instance.
 * Handles service lifecycle and dependency injection.
 */

import { DataIntegrationService } from "data-integration";
import type { Config } from "data-integration";

/**
 * Factory for managing DataIntegrationService lifecycle
 */
export class DataIntegrationFactory {
	private static instance: DataIntegrationService | null = null;
	private static config: Partial<Config> | undefined = undefined;

	/**
	 * Create and initialize the DataIntegrationService instance
	 * @param config Optional configuration overrides
	 * @returns Initialized DataIntegrationService instance
	 */
	static async createInstance(config?: Partial<Config>): Promise<DataIntegrationService> {
		if (this.instance) {
			return this.instance;
		}

		try {
			// Store config for potential recreation
			this.config = config || undefined;

			// Create and initialize the service
			const service = new DataIntegrationService(config);
			await service.initialize();

			this.instance = service;
			return this.instance;
		} catch (error) {
			throw new Error(`Failed to create DataIntegrationService: ${error}`);
		}
	}

	/**
	 * Get the existing DataIntegrationService instance
	 * @throws Error if service hasn't been initialized
	 * @returns DataIntegrationService instance
	 */
	static getInstance(): DataIntegrationService {
		if (!this.instance) {
			throw new Error(
				"DataIntegrationService not initialized. Call createInstance first.",
			);
		}
		return this.instance;
	}

	/**
	 * Check if the service has been initialized
	 * @returns true if service exists and is initialized
	 */
	static isInitialized(): boolean {
		return this.instance !== null;
	}

	/**
	 * Close and cleanup the DataIntegrationService instance
	 */
	static async closeInstance(): Promise<void> {
		if (this.instance) {
			try {
				await this.instance.close();
			} catch (error) {
				console.error("Error closing DataIntegrationService:", error);
			} finally {
				this.instance = null;
				this.config = undefined;
			}
		}
	}

	/**
	 * Recreate the service instance with existing or new config
	 * @param newConfig Optional new configuration
	 * @returns Newly initialized DataIntegrationService instance
	 */
	static async recreateInstance(newConfig?: Partial<Config>): Promise<DataIntegrationService> {
		await this.closeInstance();
		const configToUse = newConfig || this.config || undefined;
		return this.createInstance(configToUse);
	}

	/**
	 * Get the current configuration
	 * @returns Current configuration or undefined if not set
	 */
	static getConfig(): Partial<Config> | undefined {
		return this.config;
	}
}