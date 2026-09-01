# Data Integration Examples

This document provides detailed examples and use cases for the data-integration package.

## Table of Contents

1. [Basic Setup](#basic-setup)
2. [Structured Data Examples](#structured-data-examples)
3. [Unstructured Data Examples](#unstructured-data-examples)
4. [Complete Use Cases](#complete-use-cases)
5. [Advanced Patterns](#advanced-patterns)

## Basic Setup

### Initialize the Service

```typescript
import { DataIntegrationService, getConfig } from "data-integration";

// Use default configuration
const config = getConfig();
const dataIntegration = new DataIntegrationService(config);

// Or provide custom configuration
const customConfig = getConfig({
  duckdb: {
    databasePath: "./data/analytics.db",
    threads: 8,
    memoryLimit: "8GB"
  },
  chroma: {
    host: "localhost",
    port: 8000
  }
});

const dataIntegration = new DataIntegrationService(customConfig);

// Initialize the service
await dataIntegration.initialize();

// Check health
const health = await dataIntegration.healthCheck();
console.log("Service health:", health);

// Clean up when done
await dataIntegration.close();
```

## Structured Data Examples

### Example 1: CSV Sales Data Ingestion

```typescript
import { DataIntegrationService } from "data-integration";

const dataIntegration = new DataIntegrationService();
await dataIntegration.initialize();

// Ingest sales data from CSV
const salesSource = {
  type: "csv" as const,
  path: "./data/sales_2024.csv"
};

const salesResult = await dataIntegration.ingestStructured(salesSource, {
  agentId: "sales_analytics",
  operationId: "import_2024_sales",
  targetTable: "sales_2024",
  detectTypes: true
});

console.log("Sales data reference:", salesResult.dataset);
console.log("Rows imported:", salesResult.dataset.rowCount);
console.log("Schema:", salesResult.dataset.schema);
```

### Example 2: Excel Multi-Sheet Import

```typescript
// Import specific sheet from Excel
const excelSource = {
  type: "xlsx" as const,
  path: "./data/financial_report.xlsx",
  sheet: "Q1_Revenue"
};

const q1Result = await dataIntegration.ingestStructured(excelSource, {
  agentId: "finance",
  operationId: "q1_revenue_import",
  targetTable: "q1_revenue"
});

// Import another sheet
const q2Source = {
  type: "xlsx" as const,
  path: "./data/financial_report.xlsx",
  sheet: "Q2_Revenue"
};

const q2Result = await dataIntegration.ingestStructured(q2Source, {
  agentId: "finance",
  operationId: "q2_revenue_import",
  targetTable: "q2_revenue"
});
```

### Example 3: Custom Schema Mapping

```typescript
const source = {
  type: "csv" as const,
  path: "./data/raw_customers.csv"
};

// Map columns to target schema
const customMapping = {
  "Customer Name": "customer_name",
  "Email Address": "email",
  "Phone Number": "phone",
  "Join Date": "created_at"
};

const result = await dataIntegration.ingestStructured(source, {
  agentId: "crm",
  operationId: "customer_import",
  targetTable: "customers",
  customMapping
});
```

### Example 4: Query Builder Usage

```typescript
const datasetOps = dataIntegration.getDatasetOperations();

// First, get a reference to work with
const initialQuery = await datasetOps.query({
  dataset: salesReference,
  query: "SELECT * FROM sales_2024",
  agentId: "sales_analytics",
  operationId: "initial_dataset"
});

// Use QueryBuilder for complex operations
const builder = dataIntegration.createQueryBuilder(
  "sales_analytics",
  "high_value_analysis",
  // Get the temp table name from reference
  dataIntegration.getDuckDBManager().getReferenceManager().getTempTableName(initialQuery.id)!
);

const result = await builder
  .filter([
    { field: "amount", operator: "gte", value: 1000 },
    { field: "status", operator: "eq", value: "completed" }
  ])
  .aggregate({
    totalRevenue: { function: "sum", field: "amount" },
    avgOrderValue: { function: "avg", field: "amount" },
    orderCount: { function: "count", field: "id" }
  })
  .groupBy(["region", "category"])
  .orderBy("totalRevenue", "desc")
  .limit(10)
  .execute();

console.log("Analysis result:", result);
```

### Example 5: Dataset Operations Chain

```typescript
const datasetOps = dataIntegration.getDatasetOperations();

// Start with base dataset
const baseData = await datasetOps.query({
  dataset: salesReference,
  query: "SELECT * FROM sales_2024",
  agentId: "analytics",
  operationId: "base_dataset"
});

// Filter for completed orders
const completedOrders = await datasetOps.filter({
  dataset: baseData,
  conditions: [
    { field: "status", operator: "eq", value: "completed" }
  ],
  agentId: "analytics",
  operationId: "completed_orders"
});

// Aggregate by category
const categoryAnalysis = await datasetOps.aggregate({
  dataset: completedOrders,
  groupBy: ["category"],
  aggregations: {
    totalSales: { function: "sum", field: "amount" },
    orderCount: { function: "count", field: "id" },
    avgOrderValue: { function: "avg", field: "amount" }
  },
  agentId: "analytics",
  operationId: "category_analysis"
});

// Get sample for preview
const sample = await datasetOps.getDataSample(categoryAnalysis, 5);
console.log("Sample analysis:", sample);
```

### Example 6: Join Operations

```typescript
const datasetOps = dataIntegration.getDatasetOperations();

// Assume we have references for sales and products
const salesRef = /* ... */;
const productsRef = /* ... */;

// Join sales with products
const joinedData = await datasetOps.join({
  leftDataset: salesRef,
  rightDataset: productsRef,
  joinType: "inner",
  on: [
    { leftField: "product_id", rightField: "id" }
  ],
  agentId: "analytics",
  operationId: "sales_products_join"
});

// Analyze joined data
const analysis = await datasetOps.aggregate({
  dataset: joinedData,
  groupBy: ["category", "product_name"],
  aggregations: {
    totalRevenue: { function: "sum", field: "amount" },
    unitsSold: { function: "sum", field: "quantity" }
  },
  agentId: "analytics",
  operationId: "product_performance"
});
```

### Example 7: Dataset Description

```typescript
const datasetOps = dataIntegration.getDatasetOperations();

// Get detailed statistics about a dataset
const description = await datasetOps.describe({
  dataset: salesReference,
  fields: ["amount", "quantity", "status"],
  agentId: "analytics",
  operationId: "dataset_description"
});

console.log("Dataset statistics:");
Object.entries(description.statistics).forEach(([field, stats]) => {
  console.log(`${field}:`);
  console.log(`  Count: ${stats.count}`);
  console.log(`  Null count: ${stats.nullCount}`);
  console.log(`  Unique: ${stats.uniqueCount}`);
  if (stats.min !== undefined) {
    console.log(`  Min: ${stats.min}`);
    console.log(`  Max: ${stats.max}`);
    console.log(`  Mean: ${stats.mean}`);
  }
});
```

## Unstructured Data Examples

### Example 8: PDF Document Ingestion

```typescript
// Ingest a PDF document
const pdfSource = {
  type: "pdf" as const,
  path: "./docs/user_manual.pdf"
};

const result = await dataIntegration.ingestUnstructured(pdfSource, {
  collection: "documentation",
  chunkSize: 1000,
  chunkOverlap: 200,
  chunkingStrategy: "paragraph",
  customMetadata: {
    documentType: "manual",
    version: "2.0",
    language: "en"
  }
});

console.log("Document references:", result.documents);
console.log("Chunks created:", result.documents.length);
```

### Example 9: Multiple Document Types

```typescript
const documents = [
  { type: "pdf" as const, path: "./docs/report.pdf" },
  { type: "txt" as const, path: "./docs/notes.txt" },
  { type: "md" as const, path: "./docs/readme.md" }
];

const results = await Promise.all(
  documents.map(doc => 
    dataIntegration.ingestUnstructured(doc, {
      collection: "knowledge_base",
      chunkSize: 800,
      chunkOverlap: 150
    })
  )
);

console.log("Total documents processed:", results.length);
```

### Example 10: Document Search

```typescript
const docOps = dataIntegration.getDocumentOperations();

// Search for specific content
const searchResults = await docOps.search(
  "documentation",
  "How to configure authentication",
  {
    nResults: 5,
    include: ["documents", "metadatas", "distances"]
  }
);

searchResults.forEach(result => {
  console.log("Document:", result.document.title);
  console.log("Score:", result.scores[0]);
  console.log("Content preview:", result.chunks[0].content.substring(0, 100) + "...");
  console.log("---");
});
```

### Example 11: Metadata-Based Search

```typescript
// Search with metadata filters
const filteredResults = await docOps.search(
  "documentation",
  "API configuration",
  {
    nResults: 10,
    where: {
      documentType: "api",
      language: "en"
    }
  }
);
```

### Example 12: Document Retrieval and Analysis

```typescript
const docOps = dataIntegration.getDocumentOperations();

// Get full document chunks
const chunks = await docOps.getDocument(documentReference);

console.log("Document chunks:", chunks.length);
chunks.forEach((chunk, index) => {
  console.log(`Chunk ${index}: ${chunk.content.substring(0, 50)}...`);
});

// Get document metadata
const metadata = await docOps.getDocumentMetadata(documentReference);
console.log("Document metadata:", metadata);
```

## Complete Use Cases

### Use Case 1: E-commerce Sales Analysis

```typescript
import { DataIntegrationService } from "data-integration";

async function analyzeEcommerceSales() {
  const dataIntegration = new DataIntegrationService();
  await dataIntegration.initialize();

  const datasetOps = dataIntegration.getDatasetOperations();

  // 1. Import sales data
  const salesSource = {
    type: "csv" as const,
    path: "./data/ecommerce_sales.csv"
  };

  const salesData = await dataIntegration.ingestStructured(salesSource, {
    agentId: "ecommerce_analytics",
    operationId: "sales_import",
    targetTable: "sales"
  });

  // 2. Analyze high-value customers
  const highValueCustomers = await datasetOps.aggregate({
    dataset: salesData.dataset,
    groupBy: ["customer_id"],
    aggregations: {
      totalSpent: { function: "sum", field: "amount" },
      orderCount: { function: "count", field: "id" },
      avgOrderValue: { function: "avg", field: "amount" }
    },
    agentId: "ecommerce_analytics",
    operationId: "customer_analysis"
  });

  // 3. Filter for VIP customers (spent > $5000)
  const vipCustomers = await datasetOps.filter({
    dataset: highValueCustomers,
    conditions: [
      { field: "totalSpent", operator: "gte", value: 5000 }
    ],
    agentId: "ecommerce_analytics",
    operationId: "vip_customers"
  });

  // 4. Get top VIP customers
  const topVips = await datasetOps.aggregate({
    dataset: vipCustomers,
    aggregations: {
      totalRevenue: { function: "sum", field: "totalSpent" },
      customerCount: { function: "count", field: "customer_id" }
    },
    orderBy: [{ field: "totalRevenue", direction: "desc" }],
    limit: 10,
    agentId: "ecommerce_analytics",
    operationId: "top_vips"
  });

  // 5. Get results
  const results = await datasetOps.getData(topVips);
  console.log("Top VIP customers:", results);

  await dataIntegration.close();
}

analyzeEcommerceSales();
```

### Use Case 2: Document Search System

```typescript
async function buildDocumentSearchSystem() {
  const dataIntegration = new DataIntegrationService();
  await dataIntegration.initialize();

  const docOps = dataIntegration.getDocumentOperations();

  // 1. Ingest technical documentation
  const techDocs = [
    "./docs/api_reference.pdf",
    "./docs/user_guide.pdf",
    "./docs/troubleshooting.md"
  ];

  for (const docPath of techDocs) {
    const extension = docPath.split('.').pop();
    const source = {
      type: extension as "pdf" | "md",
      path: docPath
    };

    await dataIntegration.ingestUnstructured(source, {
      collection: "technical_docs",
      chunkSize: 1000,
      chunkOverlap: 200,
      customMetadata: {
        category: "technical",
        lastUpdated: new Date().toISOString()
      }
    });
  }

  // 2. Create search function
  async function searchDocumentation(query: string, maxResults = 5) {
    const results = await docOps.search(
      "technical_docs",
      query,
      { nResults: maxResults }
    );

    return results.map(result => ({
      document: result.document.title,
      relevance: result.scores[0],
      content: result.chunks[0].content,
      metadata: result.metadata
    }));
  }

  // 3. Use the search function
  const searchResults = await searchDocumentation("How to authenticate API requests");
  console.log("Search results:", searchResults);

  await dataIntegration.close();
}

buildDocumentSearchSystem();
```

### Use Case 3: Multi-Agent Data Sharing

```typescript
// Agent 1: Sales Agent
async function salesAgentWork() {
  const dataIntegration = new DataIntegrationService();
  await dataIntegration.initialize();

  // Import and analyze sales data
  const salesData = await dataIntegration.ingestStructured({
    type: "csv",
    path: "./data/sales.csv"
  }, {
    agentId: "sales_agent",
    operationId: "daily_analysis"
  });

  // Return reference for other agents
  return salesData.dataset;
}

// Agent 2: Inventory Agent
async function inventoryAgentWork(salesReference: DatasetReference) {
  const dataIntegration = new DataIntegrationService();
  await dataIntegration.initialize();

  const datasetOps = dataIntegration.getDatasetOperations();

  // Use sales data to predict inventory needs
  const inventoryAnalysis = await datasetOps.aggregate({
    dataset: salesReference,
    groupBy: ["product_id"],
    aggregations: {
      totalSold: { function: "sum", field: "quantity" },
      dailyAverage: { function: "avg", field: "quantity" }
    },
    agentId: "inventory_agent",
    operationId: "demand_forecast"
  });

  return inventoryAnalysis;
}

// Orchestration
async function multiAgentWorkflow() {
  const salesRef = await salesAgentWork();
  const inventoryRef = await inventoryAgentWork(salesRef);
  
  console.log("Multi-agent analysis complete");
}
```

### Use Case 4: Operational Database Import

```typescript
async function importOperationalData() {
  const dataIntegration = new DataIntegrationService();
  await dataIntegration.initialize();

  // Import entire operational database
  const results = await dataIntegration.importOperationalDatabase(
    "./docs/schema.sql",
    "./docs/ops_db_export.xlsx",
    "operational"
  );

  console.log("Imported tables:", Object.keys(results));

  // Work with specific tables
  const productsRef = results["product"];
  const salesRef = results["sales_order"];

  const datasetOps = dataIntegration.getDatasetOperations();

  // Analyze product performance
  const productAnalysis = await datasetOps.join({
    leftDataset: salesRef,
    rightDataset: productsRef,
    joinType: "inner",
    on: [{ leftField: "product_id", rightField: "id" }],
    agentId: "analytics",
    operationId: "product_sales_analysis"
  });

  await dataIntegration.close();
}

importOperationalData();
```

### Use Case 5: Custom Schema Mapping

```typescript
async function customMappingExample() {
  const dataIntegration = new DataIntegrationService();
  await dataIntegration.initialize();

  // Define custom column mappings
  const customMappings = {
    "Customer Name": "customer_name",
    "Email Address": "email",
    "Phone Number": "phone",
    "Join Date": "created_at",
    "Total Orders": "order_count",
    "Lifetime Value": "lifetime_value"
  };

  // Ingest with custom mapping
  const result = await dataIntegration.ingestStructured({
    type: "csv",
    path: "./data/raw_export.csv"
  }, {
    agentId: "data_migration",
    operationId: "customer_migration",
    targetTable: "customers",
    customMapping: customMappings,
    detectTypes: true
  });

  console.log("Custom mapping result:", result.dataset);

  await dataIntegration.close();
}

customMappingExample();
```

## Advanced Patterns

### Pattern 1: Batch Processing

```typescript
async function processBatchFiles(filePaths: string[]) {
  const dataIntegration = new DataIntegrationService();
  await dataIntegration.initialize();

  const results = [];
  
  for (const filePath of filePaths) {
    try {
      const extension = filePath.split('.').pop();
      const source = {
        type: extension as "csv" | "xlsx",
        path: filePath
      };

      const result = await dataIntegration.ingestStructured(source, {
        agentId: "batch_processor",
        operationId: `import_${filePath.split('/').pop()}`,
        targetTable: `batch_${results.length}`
      });

      results.push(result);
    } catch (error) {
      console.error(`Failed to process ${filePath}:`, error);
    }
  }

  await dataIntegration.close();
  return results;
}
```

### Pattern 2: Pagination for Large Datasets

```typescript
async function processLargeDataset(reference: DatasetReference) {
  const dataIntegration = new DataIntegrationService();
  await dataIntegration.initialize();

  const datasetOps = dataIntegration.getDatasetOperations();
  
  let page = 1;
  const pageSize = 1000;
  let hasMoreData = true;

  while (hasMoreData) {
    const pageData = await datasetOps.getDataPage(reference, page, pageSize);
    
    // Process current page
    console.log(`Processing page ${page}: ${pageData.data.length} records`);
    
    // Your processing logic here
    // processRecords(pageData.data);
    
    hasMoreData = page < pageData.totalPages;
    page++;
  }

  await dataIntegration.close();
}
```

### Pattern 3: Error Recovery

```typescript
async function robustIngestion(source: StructuredSource, options: StructuredIngestionOptions) {
  const dataIntegration = new DataIntegrationService();
  
  try {
    await dataIntegration.initialize();
    
    const result = await dataIntegration.ingestStructured(source, options);
    
    // Verify the result
    if (result.dataset.rowCount === 0) {
      throw new Error("No data was ingested");
    }

    return result;
  } catch (error) {
    console.error("Ingestion failed:", error);
    
    // Implement retry logic or fallback
    if (error.message.includes("connection")) {
      console.log("Retrying with new connection...");
      return robustIngestion(source, options);
    }
    
    throw error;
  } finally {
    await dataIntegration.close();
  }
}
```

### Pattern 4: Progressive Analysis

```typescript
async function progressiveAnalysis(reference: DatasetReference) {
  const dataIntegration = new DataIntegrationService();
  await dataIntegration.initialize();

  const datasetOps = dataIntegration.getDatasetOperations();

  // Step 1: Basic statistics
  const description = await datasetOps.describe({
    dataset: reference,
    agentId: "progressive",
    operationId: "step1_description"
  });

  console.log("Dataset overview:", description);

  // Step 2: Filter relevant data
  const filtered = await datasetOps.filter({
    dataset: reference,
    conditions: [
      { field: "status", operator: "eq", value: "active" }
    ],
    agentId: "progressive",
    operationId: "step2_filter"
  });

  // Step 3: Aggregate
  const aggregated = await datasetOps.aggregate({
    dataset: filtered,
    groupBy: ["category"],
    aggregations: {
      total: { function: "sum", field: "value" },
      count: { function: "count", field: "id" }
    },
    agentId: "progressive",
    operationId: "step3_aggregate"
  });

  await dataIntegration.close();
  return aggregated;
}
```

## Testing Examples

### Unit Test Example

```typescript
import { describe, it, expect } from "bun:test";
import { DataIntegrationService } from "data-integration";

describe("Data Integration", () => {
  it("should ingest CSV data", async () => {
    const dataIntegration = new DataIntegrationService();
    await dataIntegration.initialize();

    const result = await dataIntegration.ingestStructured({
      type: "csv",
      path: "./test/data/sample.csv"
    }, {
      agentId: "test",
      operationId: "test_ingestion"
    });

    expect(result.dataset.rowCount).toBeGreaterThan(0);
    expect(result.dataset.agentId).toBe("test");
    expect(result.dataset.operationId).toBe("test_ingestion");

    await dataIntegration.close();
  });
});
```

These examples demonstrate the key patterns and use cases for the data-integration package. Adapt them to your specific requirements and data sources.