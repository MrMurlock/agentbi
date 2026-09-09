/**
 * Data-Integration Service Factory
 *
 * Factory for creating and managing the DataIntegration singleton instance.
 * Handles service lifecycle and dependency injection. Server mode (strictEngines)
 * initializes both engines eagerly at startup — the Chroma service must be running.
 */

import { DataIntegration } from "data-integration";
import type { ConfigOverrides } from "data-integration";

/**
 * Factory for managing DataIntegration lifecycle
 */
export class DataIntegrationFactory {
	private static instance: DataIntegration | null = null;
	private static config: ConfigOverrides | undefined = undefined;

	/**
	 * Create and initialize the DataIntegration instance
	 * @param config Optional configuration overrides
	 * @returns Initialized DataIntegration instance
	 */
	static async createInstance(config?: ConfigOverrides): Promise<DataIntegration> {
		if (this.instance) {
			return this.instance;
		}

		try {
			// Store config for potential recreation
			this.config = config || undefined;

			// Create and initialize the service (both engines, server mode)
			const service = new DataIntegration({
				config: this.config,
				strictEngines: true,
			});
			await service.initialize();

			this.instance = service;
			return this.instance;
		} catch (error) {
			throw new Error(`Failed to create DataIntegration: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * Get the existing DataIntegration instance
	 * @throws Error if service hasn't been initialized
	 * @returns DataIntegration instance
	 */
	static getInstance(): DataIntegration {
		if (!this.instance) {
			throw new Error(
				"DataIntegration not initialized. Call createInstance first.",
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
	 * Close and cleanup the DataIntegration instance
	 */
	static async closeInstance(): Promise<void> {
		if (this.instance) {
			try {
				await this.instance.close();
			} catch (error) {
				console.error("Error closing DataIntegration:", error);
			} finally {
				this.instance = null;
				this.config = undefined;
			}
		}
	}

	/**
	 * Recreate the service instance with existing or new config
	 * @param newConfig Optional new configuration
	 * @returns Newly initialized DataIntegration instance
	 */
	static async recreateInstance(newConfig?: ConfigOverrides): Promise<DataIntegration> {
		await this.closeInstance();
		const configToUse = newConfig || this.config || undefined;
		return this.createInstance(configToUse);
	}

	/**
	 * Get the current configuration
	 * @returns Current configuration or undefined if not set
	 */
	static getConfig(): ConfigOverrides | undefined {
		return this.config;
	}
}
