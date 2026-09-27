# Research: Auto-Discovering KPIs from Database Schemas

> **Status: background research, partly superseded (2026-09-27).** The question below is still the right
> one and most of the findings are still valid as background. Three claims about *this repository* are
> no longer true and are corrected in place. For the current state of the metric layer and the decisions
> a rebuild must make, see [`server-adoption-blockers.md`](./server-adoption-blockers.md).

## Question

Can an AI agent automatically discover and propose KPIs by analyzing a database schema (table structures, column types, naming conventions, relationships) — and if so, what are the best approaches, what additional information is needed, and how can domain classification be automated?

## Context

AgentBIv4 **arrives with an empty metric layer.** The hand-curated configuration this note was written
against — a monolithic `kpi-config.yaml` with 15 KPIs across 6 subagent domains (comercial,
rentabilidad, inventario, abastecimiento, fulfillment, devoluciones), each manually defined with SQL
queries, parameters and metadata — has been deleted, along with the discovery pipeline built on top of
it. What exists now is 6 committed domain files, a reader/writer package (`packages/config`), and a
generator (`packages/kpi-generator`) that proposes KPIs, executes each proposal's SQL against the real
data, and commits only what returns rows. Producing a non-empty layer therefore needs a live model call,
and the schema signals catalogued below are the inputs that call is given.

## Findings

### 1. Information Extractable from Database Schema for KPI Identification

The following schema metadata is directly available and useful for KPI discovery:

**Structural signals (always available via INFORMATION_SCHEMA):**
- **Table names and comments** — naming patterns like `fact_*`, `order_*`, `payment_*`, `inventory_*` indicate business domain
- **Column names and types** — numeric columns suggest measures; timestamp/date columns suggest time dimensions; string columns with low cardinality suggest categorical dimensions
- **Primary/Foreign keys** — define join paths and identify fact-vs-dimension tables
- **Constraints** — NOT NULL, UNIQUE, CHECK constraints reveal business rules
- **Row counts and table sizes** — high-volume tables are likely fact/transaction tables
- **Column statistics** — distinct value counts, null rates, min/max values (available via sampling or profiling)

**Semantic signals (require enrichment):**
- **Column comments/descriptions** — if present, directly describe business meaning
- **Naming conventions** — snake_case, camelCase patterns; abbreviations like `qty`, `amt`, `rev`, `cust`
- **Status/type columns** — columns like `status`, `type`, `condition` with enumerated values reveal business processes
- **Timestamp patterns** — `created_at`, `updated_at`, `shipped_at`, `delivered_at` reveal event sequences

**Relationship signals:**
- **Foreign key graph** — identifies star/snowflake schemas; fact tables have many inbound FKs
- **Join path analysis** — tables connected through FK chains suggest dimensional modeling
- **Circular references** — may indicate self-referencing hierarchies (categories, org charts)

### 2. Common Patterns for KPI Discovery from Schema

Research and tools reveal these recurring patterns:

**Revenue/Sales KPIs (from order/transaction tables):**
- `SUM(amount)` or `SUM(total)` on order line items → Revenue
- `COUNT(DISTINCT order_id)` → Order count
- `COUNT(DISTINCT customer_id)` → Customer count
- Revenue with period-over-period comparison → Growth rate
- Revenue by category/region/channel → Breakdown metrics

**Ratio KPIs (from multiple numeric columns):**
- `SUM(revenue - cost) / SUM(revenue)` → Margin percentage
- `SUM(cost_of_goods_sold) / AVG(inventory_value)` → Inventory turnover
- `COUNT(cancelled) / COUNT(*)` → Cancellation/return rate
- `AVG(DATEDIFF(shipped, created))` → Fulfillment time

**Funnel/Process KPIs (from status columns):**
- Count by status value → Funnel stages
- Status transitions (created → shipped → delivered → completed) → Conversion rates
- Status distribution → Process efficiency

**Time-series KPIs (from timestamp columns):**
- Any metric grouped by date column → Trend analysis
- Period-over-period comparison → Growth/decline
- Moving averages → Smoothing

**Aggregate Table KPIs (pre-computed tables):**
- Tables with `agg_*`, `summary_*`, `daily_*`, `monthly_*` prefixes → Pre-computed metrics
- These often ARE the KPIs already, just needing identification

**Key heuristic from KPIAssembler (Ruby gem, 2026):**
The LLM proposes KPIs; deterministic code certifies them. Certification checks:
- Single read-only SELECT
- References tables that actually exist
- Includes tenant scope when applicable
- No JOIN without ON
- Guards divisions (NULLIF/CASE)
- Survives EXPLAIN and sample-period replay

### 3. Knowledge Graphs and Domain Maps from Schema Metadata

**Approaches found in research:**

**A. Schema-as-Graph (Neocarta, Neo4j-based):**
- Tables → nodes with properties (name, type, row count)
- Columns → child nodes
- Foreign keys → edges
- Business glossary terms → linked nodes
- Query history → usage edges
- Enables vector search over table/column descriptions for semantic discovery

**B. Semantic Layer Inference (semlayer, Cantrip, SLayer):**
- Auto-detect foreign keys from naming patterns (even undeclared FKs)
- Identify metric candidates: columns with numeric types that appear in aggregate contexts
- Build join graphs automatically
- Detect status columns and decode their values
- Find business rules in aggregate tables (e.g., "reconcile only when status <> 'cancelled'")

**C. Domain Decomposition (Databricks Lakehouse Models):**
- Three-division hierarchy: Operations, Business, Corporate
- Domains = bounded contexts (one-word, lowercase, singular)
- Subdomains = semantic groupings (two-word)
- Products = tables; Attributes = columns
- Operations + Business = ≥80% of domains; Corporate ≤20%
- Every domain must connect to at least one other via FK (no islands)

**D. LLM-Driven Ontology Construction (OntoEKG, AutoSchemaKG):**
- Extract classes and properties from schema text + sample data
- Infer hierarchical relationships between entities
- Achieves 92-95% semantic alignment with human-crafted schemas
- Can process INFORMATION_SCHEMA metadata + column descriptions

### 4. Domain Classification Approaches

**A. Naming Convention Heuristics:**
- Table prefix patterns: `fact_*`, `dim_*`, `agg_*`, `stg_*` → data layer classification
- Domain keywords in names: `order`, `customer`, `product`, `payment`, `shipment` → business domain
- Status columns with domain-specific values → process domain

**B. Structural Classification:**
- Fact tables: many inbound FKs, high row counts, numeric measure columns
- Dimension tables: few inbound FKs, moderate row counts, descriptive text columns
- Junction tables: many FKs, low row counts, bridge many-to-many relationships
- Aggregate tables: pre-computed summaries, temporal granularity columns

**C. LLM-Based Classification (3X Data Engineering case study):**
- Connect to databases, extract schema metadata + data samples
- AI-powered semantic inference generates:
  - Table purposes from naming patterns + data analysis
  - Column definitions from context + sample values
  - Domain classifications using graph-based reasoning
  - Relationship maps across databases
- 1,600+ tables classified in 3 days (vs 8-12 weeks manual)

**D. Statistical/Content-Based:**
- Column value distributions → categorical vs continuous
- Temporal patterns in data → time-series vs snapshot
- Join connectivity analysis → central vs peripheral tables
- Data volume patterns → operational vs analytical

### 5. Existing Tools and Research

**Open-Source Tools:**
| Tool | Approach | Key Feature |
|------|----------|-------------|
| **KPIAssembler** (Ruby) | LLM proposes, deterministic certifies | Schema introspection + SQL validation |
| **Cantrip** (Python) | Reads schema, infers metrics from views | Auto-discovers FKs, joins, dimensions |
| **semlayer** (Python) | Profiles columns, discovers undeclared FKs | 53% vs 34% accuracy on business questions |
| **KTX** (TypeScript) | Maps data stack, builds semantic layer | Wiki ingestion + schema sampling + join graph |
| **Neocarta** (Python/Neo4j) | Schema → knowledge graph in Neo4j | Vector search + MCP server for agents |
| **soul-schema** (Python) | LLM-generated descriptions from samples | Corrections locked permanently |
| **AutoMeta** (Python) | Deep profiling + LLM enrichment | PII detection + golden SQL generation |
| **SLayer** (Python) | Auto-ingestion, FK detection | MCP/REST API for agents |
| **Squish** (commercial) | Statistical relationship discovery | Export to dbt/Snowflake/Databricks |

**Research Papers:**
| Paper | Key Contribution |
|-------|-----------------|
| **AIDA** (2025) | Autonomous insight discovery with 200+ metrics, DSL-based exploration |
| **DAR** (2025) | Multi-agent autonomous database exploration, 32x faster than human analysts |
| **DIA** (2026) | Three-agent system: Data Interpreter → Schema Creator → Query Generator |
| **OntoEKG** (2026) | LLM-driven ontology construction from enterprise text |
| **AutoSchemaKG** (2025) | Autonomous KG construction with 95% schema alignment |
| **SNAILS** (SIGMOD 2025) | Schema naming naturalness impacts LLM accuracy |
| **NameGuess** (EMNLP 2023) | Column name expansion improves table understanding |

**Commercial Products:**
- **Codd AI**: Auto-discovers data relationships, metrics, and business rules
- **DecisionBox**: Autonomous agents that write/execute SQL, discover schema automatically
- **Doe**: Automated KPI reporting from database schemas
- **AnomalyArmor**: Intelligence agent with schema drift, freshness, data quality monitoring

## Interpretation

### Feasibility Assessment: HIGHLY FEASIBLE with caveats

**What CAN be auto-discovered from schema alone (high confidence):**
1. **Structural KPIs**: COUNT of rows, COUNT DISTINCT of key columns, SUM/AVG of numeric columns
2. **Time-series patterns**: Any metric grouped by timestamp columns
3. **Status-based metrics**: Counts and percentages from status/type columns
4. **Join paths**: FK relationships enable cross-table metrics
5. **Aggregate tables**: Pre-computed metrics are often self-evident

**What REQUIRES additional context (medium confidence):**
1. **Business meaning**: Is `amount` revenue, cost, or something else?
2. **KPI formulas**: Is margin = (revenue - cost) / revenue, or (revenue - COGS) / revenue?
3. **Thresholds/SLAs**: What's "good" vs "bad" for each metric?
4. **Domain classification**: Is this table "finance" or "operations"?
5. **Metric relationships**: Which KPIs are related, which are derived from others?

**What CANNOT be auto-discovered (requires human input):**
1. **Strategic importance**: Which KPIs matter most to the business?
2. **Business rules**: "Active customer = purchased in last 90 days"
3. **Organizational context**: Who owns each metric, who uses it?
4. **Compliance requirements**: PII handling, data governance rules
5. **Temporal business logic**: Fiscal year definitions, holiday adjustments

### Best Approaches Found

**Tier 1: Schema Profiling + LLM Enrichment (recommended starting point)**
1. Extract INFORMATION_SCHEMA metadata (tables, columns, types, keys, constraints)
2. Sample data values for context (10 rows per table)
3. Use LLM to generate descriptions and classify domains
4. Apply naming convention heuristics for initial KPI candidates
5. Validate candidates with EXPLAIN and sample queries

**Tier 2: Semantic Layer Construction**
1. Build join graph from FK relationships (declared + inferred)
2. Identify fact tables (many inbound FKs, high row counts, numeric measures)
3. Identify dimension tables (descriptive columns, low cardinality)
4. Detect status columns and decode values
5. Generate metric definitions from column patterns

**Tier 3: Knowledge Graph + Domain Map**
1. Construct graph from schema + business glossary (if available)
2. Add vector embeddings for semantic search
3. Link to query history for usage patterns
4. Enable agent discovery via MCP tools

### What Additional Information (Beyond Schema) Is Needed

| Information | Source | Priority |
|-------------|--------|----------|
| Business glossary | Existing documentation, wiki | HIGH |
| Query history / usage logs | Database query logs, BI tool logs | HIGH |
| Existing dashboard/report definitions | BI tool metadata (Looker, Metabase, etc.) | HIGH |
| Column descriptions / comments | Database metadata | HIGH |
| Sample data values | Direct database sampling | MEDIUM |
| Data dictionary | Existing docs, ERD diagrams | MEDIUM |
| Domain expert input | LLM-assisted interviews | MEDIUM |
| ETL/ELT pipeline metadata | dbt, Airflow, etc. | LOW |
| Data quality metrics | Profiling results | LOW |

### How Domain Classification Can Be Automated

**Step 1: Rule-Based Classification (fast, deterministic)**
```
IF table has FKs to order/order_item → sales domain
IF table has FKs to product/stock → inventory domain
IF table has FKs to customer/user → customer domain
IF table has status column with payment values → payment domain
IF table name contains 'log' or 'event' → analytics domain
IF table is aggregate (daily/monthly prefix) → reporting domain
```

**Step 2: LLM-Assisted Classification (contextual, handles ambiguity)**
- Feed table name, column names, sample data to LLM
- Ask: "Which business domain does this table belong to? Options: sales, inventory, finance, operations, customer, product"
- Use structured output for deterministic classification

**Step 3: Graph-Based Classification (handles relationships)**
- Build table relationship graph
- Use community detection to find natural clusters
- Map clusters to business domains based on dominant table types

**Step 4: Validation + Human Review**
- Present classifications to user for confirmation
- Learn from corrections (memory-based improvement)
- Track confidence scores for each classification

## Alternatives

1. **Full manual curation** (the approach this repo *had*, in a monolithic `kpi-config.yaml`; since deleted)
   - Pro: Complete control, domain expertise embedded
   - Con: Doesn't scale, becomes stale, misses opportunities

2. **Schema-only auto-discovery** (fully automated)
   - Pro: Zero human effort, instant setup
   - Con: Low accuracy on business meaning, generates noise

3. **Hybrid: Schema + LLM + Human review** (recommended)
   - Pro: Balances automation with accuracy, learns over time
   - Con: Requires LLM API, still needs human validation

4. **Community-driven discovery** (query history mining)
   - Pro: Surfaces actually-used metrics, real business needs
   - Con: Requires existing usage data, biased toward current patterns

## Recommendation

For AgentBIv4, implement a **three-phase auto-discovery approach**:

**Phase 1: Schema Profiling (deterministic)**
- Extract INFORMATION_SCHEMA metadata from DuckDB
- Identify fact/dimension tables from FK analysis
- Detect numeric columns as potential measures
- Detect timestamp columns as time dimensions
- Detect status columns as process indicators
- Generate initial KPI candidates using naming heuristics

**Phase 2: LLM Enrichment (contextual)**
- Sample data values for context
- Use LLM to:
  - Generate table/column descriptions
  - Classify tables into business domains
  - Propose KPI formulas from column patterns
  - Identify metric relationships and dependencies

**Phase 3: Validation + Certification (deterministic)**
- Validate each KPI candidate:
  - SQL is syntactically valid
  - Referenced tables/columns exist
  - Joins are safe (no cartesian products)
  - Divisions are guarded (NULLIF/CASE)
  - Query executes without error
- Present certified candidates to user for acceptance
- Store accepted KPIs in the existing kpi-config.yaml format

> **What actually shipped, and where this recommendation was wrong.** Phases 1 and 2 landed in
> `packages/kpi-generator` and run on every generation attempt: the data context is built once from the
> real catalogue (relations, columns, statistics, **observed value sets** — `describe` with
> `valuesLimit`, which is what lets the model draw enum literals from data rather than invent them), and
> the LLM proposes per domain. The domain catalogue is **not** classified: the 6 domains are committed
> files, so "classify tables into business domains" was answered by removing the question.
>
> Phase 3 is where this recommendation is wrong in two ways worth recording:
>
> - **There is no human review.** The autonomous no-human-gate decision stands.
> - **"Certification" was measured and then dropped.** Four real pilot runs gave round-1 survival of
>   57% / 97% / 70% / 90% at n=30 — a ~40-point spread, larger than any effect attributable to a change,
>   so a survival rate at that sample size cannot police a prompt. The surviving gate is the **execution
>   probe alone, on `rowCount > 0`**, plus a well-formed id and a declared domain. It is a real gate and
>   it is also a weak one: DuckDB does not validate enum membership on a `VARCHAR` column, so a filter
>   naming a value the column never takes returns 5,952 of 5,972 rows with no error and passes. The
>   static checks above are necessary but not sufficient, and the one check that would catch the failure
>   the static checks cannot see is a subset-correctness check the repo has no basis to write.
> - The "verify tables/columns exist" check exists but, on the evidence gathered, **relation resolution
>   is incomplete**: `catalog()` returns reference ids rather than table names, so the builder carries
>   an id forward that it cannot confirm resolves. The engine, not the checker, is what catches an
>   invented column.
> - **The parameters are most of the bar.** An early run bound every date to a pre-data window and
>   rejected 16 of 21 candidates for reasons unrelated to the model, reporting a 19% survival rate that
>   measured the harness. With data-driven binding, no-rows rejections were 0. Any future evaluation of
>   generation quality must control for the probe's parameters before it is allowed to read a rate.
>
> `kpi-config.yaml` is gone; accepted KPIs are written as one file per KPI through
> `packages/config`'s `ConfigLoader.write`, which validates the complete post-commit layout on a staged
> replica before committing anything. See [`server-adoption-blockers.md`](./server-adoption-blockers.md) §6.

This approach mirrors the proven pattern from KPIAssembler: "The LLM proposes. Code certifies."

## Open Questions

1. How to handle schemas with poor naming conventions (e.g., `t1`, `col1`, `data`)?
2. Should auto-discovered KPIs be stored separately from hand-curated ones?
3. How to detect and handle derived/mart tables vs source tables?
4. What's the right threshold for "interesting enough" to propose as a KPI?
5. How to handle multi-tenant schemas where the same table structure serves different businesses?

## Sources

- KPIAssembler (2026): https://dev.to/akshat_srivastava_1930291/kpiassembler-stop-hand-picking-kpis-let-ai-propose-them-kbo
- AutoAnalytics: https://github.com/ApartsinProjects/AutoAnalytics
- AIDA Framework: https://arxiv.org/html/2605.07202
- DAR (Data Agnostic Researcher): https://www.arxiv.org/pdf/2512.14622
- DIA (Data Intelligence Agents): https://arxiv.org/html/2606.19319
- semlayer: https://github.com/neocatalystlabs/semlayer
- Cantrip: https://pypi.org/project/cantrip/
- KTX: https://github.com/sha367/ktx
- Neocarta: https://github.com/neo4j-labs/neocarta
- soul-schema: https://github.com/menonpg/soul-schema
- AutoMeta: https://github.com/MKcodeshere/autometa
- SLayer: https://docs.motley.ai/slayer/
- Squish: https://www.squishdata.com/semantic
- Codd AI: https://www.codd.ai/
- DecisionBox: https://decisionbox.io/
- 3X Data Engineering case study: https://www.3xdataengineering.com/case-studies/1-600-undocumented-tables-cataloged-in-3-days-for-bigquery-migration
- Databricks Lakehouse Models: https://www.databricks.com/resources/architectures/lakehouse-data-models-manufacturing-industrial
- OntoEKG: https://arxiv.org/html/2602.01276
- AutoSchemaKG: https://arxiv.org/html/2505.23628
- SNAILS (SIGMOD 2025): naming conventions impact on LLM accuracy
- NameGuess (EMNLP 2023): column name expansion for table understanding
- dbt Agents Schema: https://github.com/dbt-labs/agents_schema
- Snowflake Semantic Model Generator: https://github.com/Snowflake-Labs/semantic-model-generator
- Datus (metrics generation): https://docs.datus.ai/dev/subagent/gen_metrics/
- AWS Prescriptive Guidance on Semantic Layers: https://docs.aws.amazon.com/prescriptive-guidance/latest/semantic-layer-agentic-ai-ontology-reasoning-virtual-knowledge-graph/intelligence-layer.html
