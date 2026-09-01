/**
 * Tests for Service Context
 * 
 * Note: These are unit tests that don't require actual service initialization
 * due to DuckDB initialization issues in the test environment.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test";
import { ServiceContext } from "../service-context";

describe("ServiceContext", () => {
	beforeEach(async () => {
		// Ensure clean state before each test
		await ServiceContext.reset();
	});

	afterEach(async () => {
		// Clean up after each test
		await ServiceContext.reset();
	});

	it("should report not initialized when not initialized", () => {
		expect(ServiceContext.isInitialized()).toBe(false);
	});

	it("should throw error when getting services before initialization", () => {
		expect(() => ServiceContext.getDataIntegration()).toThrow(
			"ServiceContext not initialized",
		);
	});

	it("should throw error when getting dataset operations before initialization", () => {
		expect(() => ServiceContext.getDatasetOperations()).toThrow(
			"ServiceContext not initialized",
		);
	});

	it("should throw error when getting document operations before initialization", () => {
		expect(() => ServiceContext.getDocumentOperations()).toThrow(
			"ServiceContext not initialized",
		);
	});

	it("should perform health check when not initialized", async () => {
		const health = await ServiceContext.healthCheck();
		expect(health.dataIntegration).toBe(false);
		expect(health.overall).toBe(false);
	});

	it("should reset without error when not initialized", async () => {
		await ServiceContext.reset();
		expect(ServiceContext.isInitialized()).toBe(false);
	});

	it("should shutdown without error when not initialized", async () => {
		await ServiceContext.shutdown();
		expect(ServiceContext.isInitialized()).toBe(false);
	});
});