# Arquitectura de AgentBI

Este documento describe la arquitectura del sistema a nivel humano: qué capas existen,
cómo fluye una pregunta, cómo arranca el servicio y dónde viven las decisiones
estructurales. Las instrucciones operativas para agentes están en [AGENTS.md](AGENTS.md);
el conocimiento profundo del proyecto, en [`docs/PROJECT.md`](docs/PROJECT.md) y el resto de `docs/`.

## Visión general

AgentBI es un agente que responde preguntas de BI sobre datos operacionales: el usuario
pregunta en lenguaje natural, el orquestador delega en subagentes de dominio que consultan
la capa métrica con herramientas de solo lectura, y el servidor entrega la respuesta por
streaming SSE. La capa métrica (KPIs en YAML con SQL validado) se genera una sola vez en el
arranque cuando hace falta (un clon fresco con la capa versionada en git no genera nada).

```mermaid
flowchart LR
    subgraph apps["Aplicación (apps/)"]
        SPA["SPA (SvelteKit)"] --> API["Servidor API (hono)"]
    end
    subgraph agentes["Capa de agentes (apps/server/src/agents/)"]
        ORQ["Orquestador"] -->|delegación| SUB["Subagentes de dominio"]
        ORQ -->|redacción| RED["Redactor"]
        SUB --> HERR["Herramientas (11 por dominio)"]
        RED -->|write_report| HERR
    end
    subgraph paquetes["Paquetes (packages/)"]
        CFG["config"] --> KPIG["kpi-generator"]
        KPIG --> DI["data-integration"]
    end
    subgraph datos["Almacenes de datos"]
        DUCKDB["DuckDB"]
        CHROMA["ChromaDB"]
        PG["Postgres"]
    end
    API --> ORQ
    HERR --> DI
    DI --> DUCKDB
    DI --> CHROMA
    API --> PG
```

Los nombres de los nodos de este diagrama son el vocabulario canónico del proyecto:
**SPA**, **servidor API (hono)**, **orquestador**, **subagentes de dominio**, **redactor**,
**herramientas**, **config**, **kpi-generator**, **data-integration**, **DuckDB**,
**ChromaDB**, **Postgres**.

## Flujo de una pregunta (SSE)

Un único stream SSE por pregunta, con `: ping` como latido. La respuesta parte
del orquestador; las partes analíticas las hacen los subagentes de dominio con sus
herramientas; la redacción final, opcional, la hace el redactor.

```mermaid
sequenceDiagram
    participant C as Cliente (SPA / API)
    participant S as Servidor API (hono)
    participant O as Orquestador
    participant D as Subagente de dominio
    participant T as Herramientas
    participant R as Redactor

    C->>S: pregunta (POST /api/...)
    S->>S: abre el stream SSE
    S->>O: la ejecución (hilo) de la pregunta
    O->>D: delegación al dominio
    D->>T: llamadas de solo lectura (get_kpi, filter_reference, ...)
    T->>D: filas y muestras (sin datos crudos en el contexto del orquestador)
    D->>O: hallazgos
    O->>R: delegación final (opcional, redacción del informe)
    R->>R: write_report (única escritura en disco)
    O->>S: respuesta final
    S->>C: bloques + informe (frames SSE, ": ping" entre eventos)
```

## Arranque: la escalera de dos peldaños

La capa métrica (`data/config/kpis/`) está **en git**: en un clon fresco los dos peldaños
se saltan y el sistema sirve directamente. La generación solo ocurre en un arranque en
frío (capa ausente) o por banderas explícitas (`--force-kpi-gen`, `--force-domain-gen`).

```mermaid
flowchart TD
    BOOT["Arranque de src/main.ts"] --> ESTADO{"Estado de la capa<br/>(data/config/kpis/)"}
    ESTADO -->|"dominios y KPIs vacíos (cold start)"| RUNG1["Peldaño 1: catálogo de dominios (Stage A)"]
    ESTADO -->|"catálogo presente, KPIs ausentes"| CHECK{"generated.log + cero KPIs<br/>(sin --force-kpi-gen NI cascada)?"}
    ESTADO -->|"capa poblada"| SIRVE["Sirve"]
    ESTADO -.->|"los flags de fuerza saltan la lectura"| RUNG2["Peldaño 2: generación de KPIs (Stage B)"]
    RUNG1 --> CHECK
    CHECK -->|"sí"| FAIL["Fallo del arranque: el error nombra la recuperación"]
    CHECK -->|"no"| RUNG2["Peldaño 2: generación de KPIs (Stage B)"]
    RUNG2 -->|"generación fallida"| FAIL
    RUNG2 -->|"Stage B confirmada"| SIRVE
```

Presupuesto compartido: un `CallBudget` de 30 llamadas LLM abarca los dos peldaños. El
chequeo (`generated.log` + cero KPIs) corre antes de Stage B solo en el camino sin
banderas — `--force-kpi-gen` y la cascada lo saltan; un arranque con `generated.log` y
cero KPIs falla con un error que nombra las recuperaciones (`--force-kpi-gen` o eliminar
el log), y una Stage B que falla detiene el arranque igualmente. Detallado en
[ADR-0005](docs/adr/0005-generate-the-layer-once-at-boot.md).

## Topología de despliegue

`docker-compose.deploy.yml` entrega cuatro servicios sobre una red interna de compose y
un único bind mount: `./data:/app/data`. Todo el estado mutable (capa métrica, DuckDB,
informes/plots, entradas de import) vive en ese árbol `data/`; los pins de imagen son
`oven/bun:1.4.3-debian` (ambas etapas del build), `postgres:18.3`,
`chromadb/chroma:1.0.0` y `ollama/ollama:0.40.3`. El runbook completo de despliegue
es parte de la entrega de documentación humana (`manual/DEPLOY.md`).

```mermaid
flowchart LR
    U["Puerto 3000 del host"] --> APP["app (Bun: hono + agentes)"]
    APP -->|DATABASE_URL, pg 5432| POSTGRES["postgres (postgres:18.3)"]
    APP -->|CHROMA_HOST=chroma| CHROMA["chromadb/chroma:1.0.0"]
    APP -->|OLLAMA_BASE_URL=http://ollama:11434| OLLAMA["ollama/ollama:0.40.3"]
    APP -.->|"bind mount ./data:/app/data"| DATA["data/ del host"]
```

## Capa métrica

La capa métrica es un árbol declarativo de YAML: `data/config/kpis/domains/<id>.yaml`
(catálogo de dominios, en git y de edición manual) y `kpis/<id>.yaml` (un KPI por archivo,
con su SQL de solo lectura). `packages/config` es su contrato y su lector/escritor:

- **`ConfigLoader`** con tres verbos: `get()` (escaneo determinista, validación zod +
  chequeo de seguridad SQL, consistencia cruzada entre archivos, memoización),
  `write(kpis)` (valida una réplica en preparación del layout completo antes de confirmar) y
  `writeDomains(domains)` (reemplaza el catálogo completo por rename de directorio).
- `get()` lanza cuando no hay dominios ni KPIs; la app lee ese lanzamiento como señal de
  arranque en frío, y cualquier otro lanzamiento de la capa falla el arranque nombrando la
  causa.
- `packages/kpi-generator` es la mitad LLM de la capa: propone y valida KPIs y escribe a
  través del `ConfigLoader`. La arquitectura interna de la capa de datos está en
  [`packages/data-integration/ARCHITECTURE.md`](packages/data-integration/ARCHITECTURE.md).

El "por qué" profundo de la capa declarativa y de la generación en arranque está en
[ADR-0002](docs/adr/0002-configuration-driven-kpi-layer.md),
[ADR-0004](docs/adr/0004-auto-discovered-kpi-layer.md) y
[ADR-0005](docs/adr/0005-generate-the-layer-once-at-boot.md).

## Agentes y herramientas

Cada subagente de dominio monta **11 herramientas de solo lectura** — las 9 de KPI
(`KPI_TOOL_NAMES`) más `search_company_context` (búsqueda semántica sobre RAG) y `create_plot`
(render SVG bajo la carpeta de plots). El redactor es el único agente con permiso de
escritura en disco y tiene **una sola herramienta**: `write_report`.

| Agente | Herramientas |
|---|---|
| Orquestador | delegación (sin herramientas de datos) |
| Subagentes de dominio (×N) | `list_kpis`, `get_kpi`, `describe_reference`, `read_reference`, `filter_reference`, `aggregate_reference`, `join_reference`, `sample_reference`, `describe_database`, `search_company_context`, `create_plot` |
| Redactor | `write_report` (única) |

La costura de skills (`src/agents/skills/`, árbol tracked espejado por `SKILLS_PATH`)
monta procedimientos de solo lectura por alcance:

| Directorio | Consumidor |
|---|---|
| `/analysis/` (`bi-analysis`, `data-references`, `decision-support`, `plotting`) | subagentes de dominio |
| `/reporting/` (`reporte-ejecutivo`, `reporte-anomalias`, `reporte-bajo-demanda`) | redactor |
| `/orchestrating/` (`delegacion`) | orquestador |

## Almacenes de datos

| Guarda | Rol | Notas operativas |
|---|---|---|
| DuckDB | Datos estructurados: el motor de la capa de datos referenciada (`packages/data-integration`) | Un solo escritor: los imports (`db:ops:import`, `db:docs:import`) corren con el servidor parado. |
| ChromaDB | Búsqueda semántica sobre el contexto de empresa (colección `company-context`) | Abre bajo demanda: Chroma caído **no** es fatal en el arranque normal (con la capa versionada en git); la **primera llamada a una herramienta de datos** falla nombrando `host:port`; un arranque generador (`--force-*`) sí necesita ChromaDB. La identidad de embeddings es única (transporte ollama del conf, modelo `embeddinggemma`), construida en el arranque para ingestar y consultar. |
| Postgres | Sesiones REST + checkpoints de LangGraph (via Prisma) | El arranque no aplica migraciones Prisma: correr `db:migrate:dev` / `db:migrate:prod` ANTES del primer arranque. |

## Streaming

Toda respuesta llega por **un único stream SSE** por pregunta (un run, un thread de
langgraph). El servidor escribe `: ping` como latido entre eventos para mantener viva la
conexión; el arranque del servidor y el run de streaming se separan por canal: las líneas
propias del arranque (log de la capa métrica, KPIs servidos) van a stderr en todos los
modos de entrada, y la salida de stdout lleva solo lo que el consumidor pidió.

## Seguridad

- Autenticación por un **único token bearer `AGENTBI_API_TOKEN`** (solo en modo servidor;
  `--cli`/`--ask` no lo requieren, y `/api/health` no lo pide).
- Superficie de herramientas **solo lectura**; la única escritura de disco alcanzable por
  un agente es `write_report` (redactor), acotada a la carpeta declarada en conf bajo
  `reports.path`.
- SQL protegido con dos guardas del paquete `data-integration`: `assertSelectStatement`
  (solo SELECT) y `bindNamedParameters` (parámetros por binder, nunca texto SQL incrustado).

## Decisiones clave

| ADR | Estado | Resumen en una línea |
|---|---|---|
| [ADR-0001](docs/adr/0001-reference-based-data-layer.md) | Vigente (amendada por 0003) | Capa de datos referenciada y standalone (DuckDB + ChromaDB), filas crudas fuera del contexto del LLM. |
| [ADR-0002](docs/adr/0002-configuration-driven-kpi-layer.md) | Sustituida en parte | Capa métrica configuracional con SQL parametrizado — origen de la geometría actual. |
| [ADR-0003](docs/adr/0003-dataset-checkpoints-lineage.md) | Vigente | Checkpoints de dataset: referencias con linaje y retención por sesión. |
| [ADR-0004](docs/adr/0004-auto-discovered-kpi-layer.md) | Sustituida | Pipeline de descubrimiento automático de KPIs: construido y luego reemplazado. |
| [ADR-0005](docs/adr/0005-generate-the-layer-once-at-boot.md) | Vigente | Generar la capa una vez, en el arranque, con bandera de presencia y dos etapas. |

## Dónde está la verdad profunda

- [AGENTS.md](AGENTS.md) — el mapa de módulos, comandos y gotchas operativos (inglés).
- [`docs/`](docs/PROJECT.md) — la capa de conocimiento del proyecto: `PROJECT.md`, `CONTEXT.md`,
  `adr/`, `specs/`, `stories/`, `research/`.
- [`packages/data-integration/ARCHITECTURE.md`](packages/data-integration/ARCHITECTURE.md) —
  la arquitectura interna del paquete de datos.
