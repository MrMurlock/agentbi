# Data Integration Architecture

This document provides a deep-dive into the architecture, design decisions, and internal workings of the data-integration package.

## Table of Contents

1. [Architectural Overview](#architectural-overview)
2. [Core Design Principles](#core-design-principles)
3. [Component Architecture](#component-architecture)
4. [Reference-Based Architecture](#reference-based-architecture)
5. [Data Flow Patterns](#data-flow-patterns)
6. [Storage Architecture](#storage-architecture)
7. [Type System Design](#type-system-design)
8. [Error Handling Strategy](#error-handling-strategy)
9. [Performance Considerations](#performance-considerations)
10. [Security Architecture](#security-architecture)
11. [Testing Architecture](#testing-architecture)
12. [Evolution and Extensibility](#evolution-and-extensibility)

## Architectural Overview

The data-integration package is designed as a **decoupled, reference-based data layer** that sits between operational data sources and AI agents. Its primary goal is to provide a clean abstraction for data ingestion, storage, and retrieval while maintaining independence from agent implementations.

### High-Level Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     AI Agents / Consumers                    │
│  (LangChain, deepagents, custom implementations)             │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │ agentId, operationId
                           │
┌──────────────────────────▼──────────────────────────────────┐
│              Data Integration Service Layer                   │
│  ┌──────────────────────────────────────────────────────┐  │
│  │          DataIntegrationService                        │  │
│  │  - Main orchestration interface                        │  │
│  │  - Service lifecycle management                         │  │
│  │  - Configuration management                             │  │
│  └──────────────────────────────────────────────────────┘  │
│  ┌──────────────────────────────────────────────────────┐  │
│  │          Operations Layer                             │  │
│  │  - DatasetOperations (structured data)                │  │
│  │  - DocumentOperations (unstructured data)             │  │
│  │  - QueryBuilder (query construction)                 │  │
│  └──────────────────────────────────────────────────────┘  │
│  ┌──────────────────────────────────────────────────────┐  │
│  │          Reference Management                         │  │
│  │  - ReferenceManager (UUID generation, lifecycle)     │  │
│  │  - Internal reference tracking                        │  │
│  └──────────────────────────────────────────────────────┘  │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │ internal temp tables, collections
                           │
┌──────────────────────────▼──────────────────────────────────┐
│              Storage Layer                                   │
│  ┌──────────────────────────┐  ┌──────────────────────────┐  │
│  │      DuckDBManager       │  │      ChromaManager       │  │
│  │  - Structured data       │  │  - Vector storage        │  │
│  │  - Temp tables           │  │  - Document chunks       │  │
│  │  - Query execution       │  │  - Semantic search       │  │
│  └──────────────────────────┘  └──────────────────────────┘  │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │ SQL, HTTP, embeddings
                           │
┌──────────────────────────▼──────────────────────────────────┐
│              Data Sources                                   │
│  CSV, XLSX, PDF, TXT, MD files                              │
│  Operational databases (SQLite, etc.)                       │
└─────────────────────────────────────────────────────────────┘
```

## Core Design Principles

### 1. Decoupled Design

The package is completely independent from agent implementations:

- **No Agent Dependencies**: The package doesn't know about LangChain, deepagents, or specific agent frameworks
- **Clear Boundaries**: Well-defined interfaces between layers
- **Independent Testing**: Can be tested without agent infrastructure
- **Modular Components**: Each component can be used independently

### 2. Reference-First Architecture

References are the primary currency of data exchange:

- **Lightweight Handles**: References are small objects that point to materialized data
- **Context Optimization**: Reduces context window usage in AI agents
- **Lazy Loading**: Data is only loaded when explicitly requested
- **Lifecycle Management**: References can be tracked and cleaned up

### 3. Caller Ownership of Semantics

The caller (agent) owns the semantic meaning of operations:

- **agentId**: Defined by the caller to identify their domain
- **operationId**: Defined by the caller to identify specific operations
- **No Inference**: The package doesn't try to infer these from data or queries
- **Flexible Naming**: Agents can use any naming convention that suits their needs

### 4. No Query Reconstruction

References point to materialized data, not stored queries:

- **Materialized Results**: Query results are stored in temporary tables
- **No SQL Storage**: Queries are not stored for later reconstruction
- **Stable References**: References remain valid even if the original query changes
- **Performance**: Avoids re-executing complex queries

### 5. Internal Implementation Details

Implementation details are hidden from callers:

- **Internal UUIDs**: References use internally generated UUIDs
- **Temp Table Management**: Temporary table names are generated internally
- **Schema Inference**: Type inference happens automatically
- **Lifecycle Management**: Cleanup happens automatically

## Component Architecture

### Core Components

#### DataIntegrationService

The main orchestration layer that provides the primary API:

```typescript
class DataIntegrationService {
  private duckdbManager: DuckDBManager;
  private chromaManager: ChromaManager;
  private datasetOperations: DuckDBDatasetOperations;
  private documentOperations: ChromaDocumentOperations;
  
  // Main ingestion methods
  async ingest(source: DataSource, options?: IngestionOptions): Promise<IngestionResult>
  async ingestStructured(source: StructuredSource, options: StructuredIngestionOptions): Promise<IngestionResult>
  async ingestUnstructured(source: UnstructuredSource, options: UnstructuredIngestionOptions): Promise<IngestionResult>
  
  // Service management
  async initialize(): Promise<void>
  async healthCheck(): Promise<HealthStatus>
  async close(): Promise<void>
  
  // Operation access
  getDatasetOperations(): DatasetOperations
  getDocumentOperations(): DocumentOperations
  createQueryBuilder(agentId: string, operationId: string, tableName: string): QueryBuilder
}
```

**Responsibilities:**
- Service lifecycle management
- Configuration management
- Component initialization and coordination
- High-level API exposure

#### DuckDBManager

Manages DuckDB operations for structured data:

```typescript
class DuckDBManager {
  private db: DuckDBInstance;
  private referenceManager: ReferenceManager;
  
  // Database operations
  async initialize(): Promise<void>
  async createTable(schema: string): Promise<void>
  async insertData(tableName: string, data: Record<string, unknown>[], agentId: string, operationId: string): Promise<DatasetReference>
  async query(query: string, parameters?: unknown[]): Promise<Record<string, unknown>[]>
  async queryReference(query: string, agentId: string, operationId: string, parameters?: unknown[]): Promise<DatasetReference>
  
  // Schema operations
  async getTableSchema(tableName: string): Promise<ColumnSchema[]>
  async getRowCount(tableName: string): Promise<number>
  
  // Reference management
  getReferenceManager(): ReferenceManager
  async createDatasetReference(agentId: string, operationId: string, tableName: string): Promise<DatasetReference>
}
```

**Responsibilities:**
- DuckDB connection management
- Table creation and data insertion
- Query execution and result materialization
- Reference creation and management

#### ChromaManager

Manages ChromaDB operations for unstructured data:

```typescript
class ChromaManager {
  private client: ChromaClient;
  
  // Collection management
  async initialize(): Promise<void>
  async createCollection(name: string, metadata?: Record<string, unknown>): Promise<void>
  async listCollections(): Promise<string[]>
  async deleteCollection(name: string): Promise<void>
  
  // Document operations
  async addDocuments(collection: string, chunks: DocumentChunk[]): Promise<DocumentReference[]>
  async searchDocuments(collection: string, query: string, options?: SearchOptions): Promise<SearchResults>
  async getDocument(collection: string, documentId: string): Promise<DocumentChunk[]>
  async deleteDocument(collection: string, documentId: string): Promise<void>
}
```

**Responsibilities:**
- ChromaDB connection management
- Collection lifecycle management
- Document ingestion and retrieval
- Semantic search operations

#### ReferenceManager

Manages the lifecycle of dataset references:

```typescript
class ReferenceManager {
  private references: Map<string, DatasetReference>;
  private agentIndex: Map<string, Set<string>>;  // agentId -> reference IDs
  private operationIndex: Map<string, Set<string>>;  // operationId -> reference IDs
  private tempTableMapping: Map<string, string>;  // reference ID -> temp table name
  
  // Reference creation
  createReference(agentId: string, operationId: string, schema: ColumnSchema[], rowCount: number, tempTableName?: string): DatasetReference
  
  // Reference lookup
  getReference(id: string): DatasetReference | null
  findReferencesByAgent(agentId: string): DatasetReference[]
  findReferencesByOperation(operationId: string): DatasetReference[]
  findReferencesByAgentAndOperation(agentId: string, operationId: string): DatasetReference[]
  
  // Temp table management
  getTempTableName(referenceId: string): string | null
  
  // Lifecycle management
  deleteReference(id: string): void
  deleteReferencesByAgent(agentId: string): void
  deleteReferencesByOperation(operationId: string): void
  cleanup(): void
}
```

**Responsibilities:**
- UUID generation for references
- Reference indexing and lookup
- Temp table name mapping
- Reference lifecycle management
- Cleanup and garbage collection

### Operations Layer

#### DatasetOperations

Provides structured data manipulation operations:

```typescript
class DuckDBDatasetOperations implements DatasetOperations {
  private duckdbManager: DuckDBManager;
  
  // Core operations
  async query(input: QueryDatasetInput): Promise<DatasetReference>
  async filter(input: FilterDatasetInput): Promise<DatasetReference>
  async aggregate(input: AggregateDatasetInput): Promise<DatasetReference>
  async join(input: JoinDatasetInput): Promise<DatasetReference>
  async sample(input: SampleDatasetInput): Promise<DatasetReference>
  async describe(input: DescribeDatasetInput): Promise<DatasetDescription>
  
  // Data retrieval
  async getData(reference: DatasetReference): Promise<Record<string, unknown>[]>
  async getDataPage(reference: DatasetReference, page: number, pageSize: number): Promise<PaginatedResult>
  async getDataSample(reference: DatasetReference, size: number): Promise<Record<string, unknown>[]>
}
```

**Responsibilities:**
- Dataset manipulation operations
- Reference resolution and validation
- Data retrieval with pagination and sampling
- Statistical analysis

#### QueryBuilder

Provides fluent API for query construction:

```typescript
class QueryBuilder {
  private duckdbManager: DuckDBManager;
  private agentId: string;
  private operationId: string;
  private tableName: string;
  
  // Query building methods
  filter(conditions: FilterCondition[]): QueryBuilder
  join(rightRelation: string, onConditions: JoinCondition[], joinType: JoinType): QueryBuilder
  aggregate(aggregations: AggregationConfig): QueryBuilder
  groupBy(fields: string[]): QueryBuilder
  orderBy(field: string, direction: SortDirection): QueryBuilder
  limit(value: number): QueryBuilder
  sample(size: number, method: SampleMethod, seed?: number): QueryBuilder
  
  // Execution
  async execute(): Promise<DatasetReference>
  async getData(): Promise<Record<string, unknown>[]>
  
  // Reset
  reset(): QueryBuilder
}
```

**Responsibilities:**
- Fluent query construction API
- SQL generation from method calls
- Query execution and materialization
- Safe SQL construction

### Ingestion Layer

#### Structured Data Ingestion

```typescript
// Parsers
class ExcelParser {
  async parse(source: StructuredSource): Promise<Record<string, unknown>[]>
  async getSheetNames(source: StructuredSource): Promise<string[]>
  async getSheetStructure(source: StructuredSource, sheetName?: string): Promise<SheetStructure>
}

class CSVParser {
  async parse(source: StructuredSource): Promise<Record<string, unknown>[]>
  parseCSV(content: string): Record<string, unknown>[]
  async getStructure(source: StructuredSource): Promise<CSVStructure>
}

// Schema mapping
class SchemaMapper {
  mapData(tableName: string, data: Record<string, unknown>[], customMapping?: Record<string, string>): Record<string, unknown>[]
  transformValue(value: unknown): unknown
  generateTableSchema(tableName: string, sampleData: Record<string, unknown>): string
  inferSchemaFromData(data: Record<string, unknown>[]): SchemaInference
}
```

#### Unstructured Data Ingestion

```typescript
class TextExtractor {
  async extract(source: UnstructuredSource): Promise<string>
  async extractMetadata(source: UnstructuredSource): Promise<DocumentMetadata>
}

class Chunker {
  chunk(documentId: string, text: string, metadata?: ChunkMetadata): DocumentChunk[]
  setChunkSize(size: number): void
  setChunkOverlap(overlap: number): void
  setStrategy(strategy: ChunkingStrategy): void
}

class DocumentProcessor {
  private textExtractor: TextExtractor;
  private chunker: Chunker;
  
  async process(source: UnstructuredSource, options?: UnstructuredIngestionOptions): Promise<ProcessedDocument>
  cleanText(text: string): string
  extractStructuredInfo(text: string): StructuredInfo
}
```

## Reference-Based Architecture

### Reference Structure

References are the primary data objects exchanged between the integration layer and agents:

```typescript
interface DatasetReference {
  id: string;              // Internal UUID
  agentId: string;         // Caller-provided semantic identifier
  operationId: string;     // Caller-provided operation identifier
  source: "duckdb";        // Data source identifier
  schema: ColumnSchema[];  // Schema metadata
  rowCount: number;        // Number of rows in dataset
}
```

### Reference Lifecycle

```
┌─────────────────────────────────────────────────────────────┐
│  1. Creation                                                  │
│     - Caller provides agentId and operationId               │
│     - Integration layer generates internal UUID            │
│     - Creates temp table and stores mapping                 │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │
┌──────────────────────────▼──────────────────────────────────┐
│  2. Usage                                                     │
│     - Reference passed between operations                    │
│     - Operations resolve temp table via ReferenceManager     │
│     - Derived operations create new references               │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │
┌──────────────────────────▼──────────────────────────────────┐
│  3. Cleanup                                                  │
│     - Automatic cleanup on service close                    │
│     - Manual cleanup via deleteReference                    │
│     - Temp tables dropped when connection closes            │
└─────────────────────────────────────────────────────────────┘
```

### Reference Resolution

When an operation receives a reference, it resolves the physical data:

```typescript
// 1. Receive reference
const reference: DatasetReference = /* from previous operation */;

// 2. Resolve temp table name
const tempTableName = referenceManager.getTempTableName(reference.id);

// 3. Use temp table in query
const query = `SELECT * FROM ${tempTableName} WHERE ...`;

// 4. Create new reference for result
const newReference = referenceManager.createReference(
  agentId, operationId, newSchema, newRowCount, newTempTableName
);
```

## Data Flow Patterns

### Structured Data Flow

```
┌─────────────────────────────────────────────────────────────┐
│  1. Ingestion Phase                                         │
│     File (CSV/XLSX) → Parser → SchemaMapper → DuckDBManager │
│     → Temp Table → DatasetReference                         │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │
┌──────────────────────────▼──────────────────────────────────┐
│  2. Operation Phase                                         │
│     DatasetReference → DatasetOperations → QueryBuilder     │
│     → DuckDBManager → New Temp Table → New Reference       │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │
┌──────────────────────────▼──────────────────────────────────┐
│  3. Retrieval Phase                                          │
│     DatasetReference → DatasetOperations → DuckDBManager   │
│     → Data → Caller                                          │
└─────────────────────────────────────────────────────────────┘
```

### Unstructured Data Flow

```
┌─────────────────────────────────────────────────────────────┐
│  1. Ingestion Phase                                         │
│     File (PDF/TXT/MD) → TextExtractor → Chunker →           │
│     DocumentProcessor → ChromaManager → DocumentReference   │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │
┌──────────────────────────▼──────────────────────────────────┐
│  2. Search Phase                                             │
│     Query → DocumentOperations → ChromaManager →            │
│     Vector Search → DocumentSearchResult                    │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │
┌──────────────────────────▼──────────────────────────────────┐
│  3. Retrieval Phase                                          │
│     DocumentReference → DocumentOperations → ChromaManager │
│     → Document Chunks → Caller                               │
└─────────────────────────────────────────────────────────────┘
```

## Storage Architecture

### DuckDB Storage

**Characteristics:**
- Embedded columnar database
- In-memory or file-based storage
- Temporary tables for query results
- Automatic schema inference

**Table Management:**
```
Persistent Tables:
- Created from schema.sql (operational database)
- Created from ingestion with detectTypes: true
- Persist across sessions

Temporary Tables:
- Created for query results
- Pattern: temp_<agentId>_<operationId>_<timestamp>
- Automatically cleaned up on session close
- Used for intermediate query results
```

### ChromaDB Storage

**Characteristics:**
- Vector database for semantic search
- Collections for document organization
- Chunk-based document storage
- Metadata filtering support

**Collection Management:**
```
Collections:
- Named logical groupings of documents
- Can have associated metadata
- Support semantic search within collection
- Documents stored as chunks with embeddings
```

## Type System Design

### Type Hierarchy

```
┌─────────────────────────────────────────────────────────────┐
│  Core Types                                                  │
│  - DatasetReference (structured data reference)             │
│  - DocumentReference (unstructured data reference)           │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │
┌──────────────────────────▼──────────────────────────────────┐
│  Source Types                                                │
│  - StructuredSource (CSV, XLSX, XLS)                        │
│  - UnstructuredSource (PDF, TXT, MD)                        │
│  - DataSource (union of both)                                │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │
┌──────────────────────────▼──────────────────────────────────┐
│  Result Types                                                │
│  - IngestionResult (union type)                              │
│  - StructuredIngestionResult                                  │
│  - UnstructuredIngestionResult                               │
└──────────────────────────┬──────────────────────────────────┘
                           │
                           │
┌──────────────────────────▼──────────────────────────────────┐
│  Operation Input Types                                       │
│  - QueryDatasetInput                                         │
│  - FilterDatasetInput                                        │
│  - AggregateDatasetInput                                     │
│  - JoinDatasetInput                                          │
│  - SampleDatasetInput                                        │
│  - DescribeDatasetInput                                      │
└─────────────────────────────────────────────────────────────┘
```

### Type Safety Guarantees

The type system provides:

1. **Compile-time validation** of operation inputs
2. **Explicit agentId/operationId** requirements
3. **Source type discrimination** (structured vs unstructured)
4. **Result type discrimination** for handling different outcomes

## Error Handling Strategy

### Error Categories

1. **Initialization Errors**
   - Service startup failures
   - Connection errors
   - Configuration errors

2. **Ingestion Errors**
   - File not found
   - Parse errors
   - Schema validation errors

3. **Operation Errors**
   - Invalid references
   - Query execution errors
   - Type conversion errors

4. **Resource Errors**
   - Memory exhaustion
   - Disk space issues
   - Connection timeouts

### Error Handling Pattern

```typescript
try {
  const result = await operation();
} catch (error) {
  if (error instanceof InitializationError) {
    // Handle initialization issues
  } else if (error instanceof ValidationError) {
    // Handle validation issues
  } else if (error instanceof ResourceError) {
    // Handle resource issues
  } else {
    // Handle unexpected errors
  }
}
```

## Performance Considerations

### Memory Management

1. **Reference-Based Design**: Minimizes memory usage by avoiding data duplication
2. **Lazy Loading**: Data only loaded when explicitly requested
3. **Batch Processing**: Configurable batch sizes for large operations
4. **Cleanup**: Automatic cleanup of temporary resources

### Query Optimization

1. **Materialized Results**: Query results stored in temp tables for reuse
2. **Indexing**: DuckDB automatic indexing for common operations
3. **Columnar Storage**: Optimized for analytical queries
4. **Vector Search**: ChromaDB optimized for similarity search

### Scalability Considerations

1. **Connection Pooling**: DuckDB single connection design (suitable for embedded use)
2. **Batch Operations**: Support for batch document ingestion
3. **Pagination**: Built-in pagination for large datasets
4. **Sampling**: Efficient sampling for data exploration

## Security Architecture

### SQL Injection Prevention

The package prevents SQL injection through:

1. **No Parameterized Table Names**: Table names are generated internally
2. **Safe Identifier Construction**: Identifiers are validated before use
3. **Parameter Binding**: Values are properly parameterized
4. **Input Validation**: File paths and inputs are validated

### Access Control

1. **File System Access**: Limited to configured directories
2. **Network Access**: Limited to configured services
3. **Resource Limits**: Configurable memory and thread limits
4. **Sandboxing**: DuckDB runs in embedded mode

## Testing Architecture

### Testing Strategy

1. **Unit Tests**: Individual component testing
2. **Integration Tests**: Component interaction testing
3. **End-to-End Tests**: Complete workflow testing
4. **Mock Testing**: External service mocking

### Test Isolation

1. **In-Memory DuckDB**: Uses `:memory:` for testing
2. **Mock ChromaDB**: ChromaDB operations mocked for unit tests
3. **Test Fixtures**: Reusable test data and configurations
4. **Cleanup**: Automatic test cleanup

## Evolution and Extensibility

### Extension Points

1. **Custom Parsers**: Extend for new file formats
2. **Custom Operations**: Add new dataset operations
3. **Custom Chunking Strategies**: Extend document processing
4. **Custom Schema Mappings**: Add domain-specific mappings

### Future Enhancements

1. **Additional Data Sources**: Support for databases, APIs, etc.
2. **Advanced Query Patterns**: Window functions, CTEs, etc.
3. **Distributed Processing**: Support for distributed DuckDB
4. **Advanced Vector Operations**: Hybrid search, reranking, etc.

### Migration Path

1. **Versioning**: Semantic versioning for API changes
2. **Deprecation**: Gradual deprecation of old APIs
3. **Migration Guides**: Documentation for API changes
4. **Backward Compatibility**: Maintain compatibility where possible

This architecture provides a solid foundation for the data-integration package, ensuring it remains maintainable, extensible, and performant while meeting the needs of AI agents and data science applications.