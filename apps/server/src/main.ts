/**
 * Main Server Entry Point
 * 
 * Initializes services and sets up the server lifecycle.
 * Data import will be handled through future API endpoints, not on startup.
 */

import { ConfigLoader, type Config } from "config";
import { CONFIG_PATH } from "./config-path";
import { ServiceContext } from "./services/service-context";

/**
 * Main server initialization function
 */
async function main() {
	try {
		console.log("Starting AgentBIv4 server...");

		// Initialize data-integration service (DuckDB + ChromaDB only)
		// NOTE: No automatic data import on startup
		// Data will be imported through future API endpoints
		console.log("Initializing data-integration service...");
		await ServiceContext.initialize();
		console.log("Data-integration service initialized successfully");

		// Load KPI configuration after data/service init completes (never during).
		// Fail-fast for a broken metric layer, except on a fresh data state with no
		// configuration at all: that is a warning, not a startup crash.
		//
		// This process's own `ConfigLoader`. It never writes — generation happens in
		// the import script, a different process — so its memoization is just a
		// cache of the layer this process serves.
		console.log("Loading KPI configuration...");
		const configLoader = new ConfigLoader(CONFIG_PATH);
		let loaded: Config | undefined;
		try {
			loaded = await configLoader.get();
			const domains = loaded.domains.length;
			const kpis = loaded.kpis.length;
			console.log(`KPI configuration loaded: ${domains} domains, ${kpis} KPIs`);
			// The six domain files are committed, so `get()` *succeeds* on a layer that
			// has domains and no KPIs. The both-empty rule below therefore cannot fire
			// here, and without this line the operator would see "6 domains, 0 KPIs"
			// with no hint that the layer is machine-only and awaiting a paid
			// generation run. The rule stays, because it is what keeps the catch live.
			if (kpis === 0) {
				console.warn(
					`Metric layer has ${domains} domain(s) and no KPIs: nothing has been generated yet. ` +
						"Run `bun run db:ops:import` to generate it (or `--force` to regenerate).",
				);
			}
		} catch (error) {
			const catalog = await ServiceContext.getDataIntegration()
				.catalog()
				.catch(() => []);
			if (catalog.length === 0) {
				const reason = error instanceof Error ? error.message : String(error);
				console.warn(
					`No data imported yet and KPI configuration is unavailable (${reason}); ` +
						"starting without a metric layer",
				);
			} else {
				throw error;
			}
		}

		// Perform health check
		const health = await ServiceContext.healthCheck();
		console.log("Service health check:", health);

		// TODO: Set up API routes when Hono server is implemented
		// TODO: Set up graceful shutdown handlers

		console.log("Server initialized successfully");
		console.log("Ready to accept requests");

		// Keep the process running
		// In a real implementation, this would start the HTTP server
		process.on("SIGTERM", shutdown);
		process.on("SIGINT", shutdown);
	} catch (error) {
		console.error("Failed to initialize server:", error);
		process.exit(1);
	}
}

/**
 * Graceful shutdown handler
 */
async function shutdown() {
	console.log("Shutting down gracefully...");
	try {
		await ServiceContext.shutdown();
		console.log("Server shutdown complete");
		process.exit(0);
	} catch (error) {
		console.error("Error during shutdown:", error);
		process.exit(1);
	}
}

// Start the server if this file is run directly
if (import.meta.main) {
	main().catch((error) => {
		console.error("Fatal error during server startup:", error);
		process.exit(1);
	});
}