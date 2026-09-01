/**
 * Main Server Entry Point
 * 
 * Initializes services and sets up the server lifecycle.
 * Data import will be handled through future API endpoints, not on startup.
 */

import { ServiceContext } from "./services/service-context";
import { getKPILoader } from "./config/kpi-loader";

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

		// Load KPI configuration
		console.log("Loading KPI configuration...");
		const kpiLoader = getKPILoader();
		await kpiLoader.load();
		const config = kpiLoader.getConfiguration();
		console.log(
			`KPI configuration loaded: ${Object.keys(config?.subagents || {}).length} subagents, ${kpiLoader.getAllKPIs().length} KPIs`,
		);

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