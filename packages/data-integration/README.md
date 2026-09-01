# Data Integration Package

A reference-based data integration layer designed for AI agents and data science applications. This package provides a decoupled abstraction layer between operational data sources and AI agents, focusing on structured (DuckDB) and unstructured (ChromaDB) data management.

## Overview

The data-integration package serves as a sophisticated data layer that:

- **Ingests structured data** from CSV, XLSX, and operational databases
- **Processes unstructured documents** (PDF, TXT, MD) for semantic search
- **Manages references** instead of raw data to optimize AI agent context
- **Supports query building** without requiring agents to write SQL
- **Operates independently** from agent implementations for testing and modularity

## Key Features

- **Reference-Based Architecture**: Returns dataset/document references by default, avoiding context saturation
- **Caller-Owned Semantics**: Uses `agentId` and `operationId` defined by the calling agent
- **Internal Reference Management**: Manages UUIDs and temporary tables internally
- **Generic Schema Mapping**: Automatically infers schemas without hardcoding
- **Multi-Format Support**: CSV, XLSX, PDF, TXT, MD ingestion
- **Vector Search**: ChromaDB integration for semantic document search
- **Type-Safe**: Full TypeScript support with comprehensive type definitions

## Target Users

- **AI Agents**: LangChain/deepagent implementations that need data access
- **Data Scientists**: Analysts working with structured and unstructured data
- **Developers**: Teams building data-intensive applications

## Architecture Principles

1. **Decoupled Design**: The package is completely independent from agent implementations
2. **Reference-First**: Operations return references by default, not raw data
3. **Caller Ownership**: Semantic identifiers (`agentId`, `operationId`) are provided by the caller
4. **No Query Reconstruction**: References point to materialized data, not stored queries
5. **Independent Testing**: Can be tested without external infrastructure using mocks

## Installation

```bash
cd packages/data-integration
bun install
```

## Dependencies

- `@duckdb/node-api` - Embedded columnar database for structured data
- `chromadb` - Vector database for semantic search
- `xlsx` - Excel file parsing
- `pdf-parse` - PDF text extraction
- `zod` - Configuration validation

## Infrastructure Setup

The package requires Docker Compose infrastructure for ChromaDB:

```bash
# From project root
bun run infra:start
```

This starts ChromaDB and other required services.

## Quick Start

### Basic Initialization

```typescript
import { DataIntegrationService, getConfig } from "data-integration";

const config = getConfig();
const dataIntegration = new DataIntegrationService(config);

await dataIntegration.initialize();
```

### Structured Data Ingestion

```typescript
// Ingest CSV data
const csvSource = {
  type: "csv" as const,
  path: "./data/sales.csv"
};

const result = await dataIntegration.ingestStructured(csvSource, {
  agentId: "sales_analytics",
  operationId: "daily_sales_import",
  targetTable: "sales_data"
});

console.log("Dataset reference:", result.dataset);
```

### Unstructured Data Ingestion

```typescript
// Ingest PDF documents
const pdfSource = {
  type: "pdf" as const,
  path: "./docs/report.pdf"
};

const result = await dataIntegration.ingestUnstructured(pdfSource, {
  collection: "reports",
  chunkSize: 1000,
  chunkOverlap: 200
});

console.log("Document references:", result.documents);
```

### Query Operations

```typescript
const datasetOps = dataIntegration.getDatasetOperations();

// Execute a query
const queryResult = await datasetOps.query({
  dataset: existingReference,
  query: "SELECT * FROM sales_data WHERE amount > 1000",
  agentId: "sales_analytics",
  operationId: "high_value_sales"
});

// Filter data
const filtered = await datasetOps.filter({
  dataset: queryResult,
  conditions: [
    { field: "status", operator: "eq", value: "completed" }
  ],
  agentId: "sales_analytics",
  operationId: "completed_sales"
});
```

## Configuration

Configuration is managed through a typed schema:

```typescript
import { getConfig } from "data-integration";

const config = getConfig({
  duckdb: {
    databasePath: "./data/bi.db",
    readonly: false,
    threads: 4,
    memoryLimit: "4GB"
  },
  chroma: {
    host: "localhost",
    port: 8000,
    tls: false
  },
  ingestion: {
    chunkSize: 1000,
    chunkOverlap: 200,
    batchSize: 100,
    validateSchema: true
  }
});
```

### Configuration Options

| Section   | Option          | Type    | Default            | Description                              |
|-----------|-----------------|---------|--------------------|------------------------------------------|
| `duckdb`  | `databasePath`  | string  | `"./data/bi.db"`    | Path to DuckDB database file             |
| `duckdb`  | `readonly`      | boolean | `false`            | Whether database is read-only             |
| `duckdb`  | `threads`       | number  | `4`                | Number of worker threads                 |
| `duckdb`  | `memoryLimit`   | string  | `undefined`        | Memory limit (e.g., "4GB")               |
| `chroma`  | `host`          | string  | `"localhost"`      | ChromaDB host                            |
| `chroma`  | `port`          | number  | `8000`             | ChromaDB port                            |
| `chroma`  | `tls`           | boolean | `false`            | Use TLS for ChromaDB                     |
| `ingestion` | `chunkSize`   | number  | `1000`             | Default chunk size for documents         |
| `ingestion` | `chunkOverlap`| number  | `200`              | Default chunk overlap                    |
| `ingestion` | `batchSize`   | number  | `100`              | Batch size for ingestion                 |
| `ingestion` | `validateSchema`| boolean | `true`          | Validate schema during ingestion        |

## Key Concepts

### Reference-Based Architecture

The package uses references instead of returning raw data by default. This prevents AI agents from being overwhelmed with large datasets and allows them to work with lightweight pointers to data.

**Benefits:**

- Reduces context window usage in AI agents
- Enables lazy loading of data when needed
- Provides consistent handles for data across operations
- Improves performance by avoiding unnecessary data transfer

### agentId and operationId

Semantic identifiers provided by the calling agent:

- **agentId**: Identifies the agent or domain (e.g., "finanzas", "ventas", "inventario")
- **operationId**: Identifies the specific operation (e.g., "kpi_ventas", "analisis_productos")

These are **not** inferred from the data or query - they are explicitly provided by the caller.

### Internal UUID Management

The package generates internal UUIDs for references using the format: `ref_<timestamp>_<random_string>`. These internal IDs are:

- Stable and unique across the session
- Completely separate from caller-provided identifiers
- Used internally for reference lifecycle management
- Not exposed as part of the public API contract

### Temporary Tables

DuckDB temporary tables are used to materialize query results:

- Generated with pattern: `temp_<agentId>_<operationId>_<timestamp>`
- Managed internally by ReferenceManager
- Automatically cleaned up on session close
- Provide isolated working datasets for operations

### Schema Inference

The SchemaMapper automatically infers DuckDB types from data:

- Numbers → `INTEGER` or `DOUBLE`
- Booleans → `BOOLEAN`
- Date strings → `TIMESTAMP`
- Other values → `VARCHAR`

Can be customized with optional column mappings.

## Structured Data Workflow

### 1. Ingestion

```typescript
// CSV ingestion
const csvResult = await dataIntegration.ingestStructured({
  type: "csv",
  path: "./data/products.csv"
}, {
  agentId: "inventory",
  operationId: "product_import",
  targetTable: "products"
});

// Excel ingestion
const excelResult = await dataIntegration.ingestStructured({
  type: "xlsx",
  path: "./data/sales.xlsx",
  sheet: "Q1_2024"
}, {
  agentId: "sales",
  operationId: "quarterly_import"
});
```

### 2. Query Building

```typescript
const builder = dataIntegration.createQueryBuilder(
  "sales_analytics",
  "monthly_analysis",
  "sales_data"
);

const result = await builder
  .filter([{ field: "amount", operator: "gte", value: 1000 }])
  .aggregate({
    totalRevenue: { function: "sum", field: "amount" },
    orderCount: { function: "count", field: "id" }
  })
  .groupBy(["category"])
  .execute();
```

### 3. Dataset Operations

```typescript
const datasetOps = dataIntegration.getDatasetOperations();

// Filter
const filtered = await datasetOps.filter({
  dataset: reference,
  conditions: [
    { field: "status", operator: "eq", value: "completed" },
    { field: "date", operator: "gte", value: "2024-01-01" }
  ],
  agentId: "sales",
  operationId: "recent_completed"
});

// Aggregate
const aggregated = await datasetOps.aggregate({
  dataset: filtered,
  groupBy: ["category"],
  aggregations: {
    totalSales: { function: "sum", field: "amount" },
    avgOrder: { function: "avg", field: "amount" }
  },
  agentId: "sales",
  operationId: "category_analysis"
});

// Join
const joined = await datasetOps.join({
  leftDataset: salesRef,
  rightDataset: productsRef,
  joinType: "inner",
  on: [
    { leftField: "product_id", rightField: "id" }
  ],
  agentId: "analytics",
  operationId: "sales_products_join"
});
```

### 4. Data Retrieval

```typescript
// Get all data (use carefully with large datasets)
const data = await datasetOps.getData(reference);

// Get paginated data
const page = await datasetOps.getDataPage(reference, 1, 100);

// Get sample data
const sample = await datasetOps.getDataSample(reference, 10);
```

## Unstructured Data Workflow

### 1. Document Ingestion

```typescript
const result = await dataIntegration.ingestUnstructured({
  type: "pdf",
  path: "./docs/manual.pdf"
}, {
  collection: "documentation",
  chunkSize: 1000,
  chunkOverlap: 200,
  chunkingStrategy: "paragraph",
  customMetadata: {
    author: "John Doe",
    version: "1.0"
  }
});
```

### 2. Document Search

```typescript
const docOps = dataIntegration.getDocumentOperations();

const results = await docOps.search(
  "documentation",
  "How to configure the system",
  { nResults: 5 }
);

results.forEach(result => {
  console.log("Document:", result.document.title);
  console.log("Relevance:", result.scores);
  console.log("Content:", result.chunks[0].content);
});
```

### 3. Document Retrieval

```typescript
// Get full document
const chunks = await docOps.getDocument(documentReference);

// Get metadata
const metadata = await docOps.getDocumentMetadata(documentReference);
```

## Operational Database Import

The package includes utilities for importing operational databases:

```typescript
const results = await dataIntegration.importOperationalDatabase(
  "./docs/schema.sql",
  "./docs/ops_db_export.xlsx",
  "operational"
);

// Results contain DatasetReference for each imported table
console.log("Imported tables:", Object.keys(results));
```

Or use the provided script:

```bash
bun run db:ops:import
```

## Best Practices

### Memory Management

- Use references by default, only retrieve data when explicitly needed
- Use pagination for large datasets: `getDataPage()`
- Use sampling for exploration: `getDataSample()`
- Clean up references when no longer needed

### Reference Lifecycle

- References are valid for the duration of the session
- Temporary tables are cleaned up on `close()`
- Use meaningful `agentId` and `operationId` for debugging
- Consider reference expiration for long-running applications

### Error Handling

```typescript
try {
  const result = await dataIntegration.ingestStructured(source, options);
} catch (error) {
  if (error.message.includes("No data found")) {
    // Handle empty source
  } else if (error.message.includes("Schema validation")) {
    // Handle schema issues
  } else {
    // Handle other errors
  }
}
```

### Performance Considerations

- Batch ingestion using `batchSize` configuration
- Use appropriate chunk sizes for document processing
- Limit query results with `limit()` in QueryBuilder
- Consider memory limits for large file processing

### Security

- The package prevents SQL injection by avoiding parameterized table names
- Internal table names are generated and validated
- Caller-provided identifiers are used only for metadata, not SQL construction
- Always validate file paths before ingestion

## Testing

Run the test suite:

```bash
# Run all tests
bun test

# Run unit tests only
bun run test:unit

# Run integration tests
bun run test:integration
```

Type checking:

```bash
bun run check-types
```

## Development

### Project Structure

```text
packages/data-integration/
├── src/
│   ├── core/              # Core managers
│   │   ├── DataIntegration.ts
│   │   ├── DuckDBManager.ts
│   │   ├── ChromaManager.ts
│   │   └── ReferenceManager.ts
│   ├── operations/        # Data operations
│   │   ├── DatasetOperations.ts
│   │   ├── DocumentOperations.ts
│   │   └── QueryBuilder.ts
│   ├── ingestion/         # Data ingestion
│   │   ├── structured/
│   │   └── unstructured/
│   ├── types/             # Type definitions
│   ├── config/            # Configuration
│   └── scripts/           # Utility scripts
├── src/__tests__/         # Test files
└── README.md
```

### Scripts

- `bun run db:ops:import` - Import operational database
- `bun test` - Run tests
- `bun run check-types` - Type checking
- `bun run build` - Build package

## Troubleshooting

### Common Issues

**Issue**: ChromaDB connection fails
- **Solution**: Ensure Docker Compose infrastructure is running: `bun run infra:start`

**Issue**: DuckDB initialization fails
- **Solution**: Check database path permissions and disk space

**Issue**: Type errors during compilation
- **Solution**: Run `bun run check-types` and verify TypeScript configuration

**Issue**: Memory errors with large files
- **Solution**: Reduce `batchSize` in configuration or process files in chunks

### Debugging Tips

- Enable detailed logging by checking error messages
- Use `healthCheck()` to verify service status
- Test with small datasets first
- Use `describe()` operation to understand data structure

## Additional Documentation

- [EXAMPLES.md](./EXAMPLES.md) - Detailed usage examples and use cases
- [ARCHITECTURE.md](./ARCHITECTURE.md) - Architecture deep-dive and design decisions

## License

Part of the AgentBIv4 project.