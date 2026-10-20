# AgentBI

AgentBI es un agente de IA que responde preguntas de inteligencia de negocio sobre datos
operacionales. El usuario pregunta en lenguaje natural desde una web (SPA SvelteKit) o por
API; un orquestador delega en subagentes de dominio que consultan una capa métrica de KPIs
con herramientas de solo lectura, y la respuesta llega por streaming SSE. La entrada
predeterminada es el **servidor API** (`apps/server`, REST + SSE sobre hono, con
autenticación bearer `AGENTBI_API_TOKEN`); la SPA se sirve same-origin bajo `/`. Los
reportes, cuando se piden, los compone un subagente redactor con la herramienta `write_report`.

## Características

- **Capa métrica declarativa** (`data/config/kpis/`): catálogo de dominios + un KPI por
  archivo YAML, con SQL validado; en git, así que un clon fresco arranca sin generar nada.
- **Agente**: orquestador + un subagente por dominio + redactor; skills procedurales por
  alcance (`analysis` → subagentes, `reporting` → redactor, `orchestrating` → orquestador).
- **11 herramientas de solo lectura por subagente** (`list_kpis`, `get_kpi`,
  `describe_reference`, `read_reference`, `filter_reference`, `aggregate_reference`,
  `join_reference`, `sample_reference`, `describe_database`, `search_company_context`,
  `create_plot`); `write_report` existe solo en el redactor y es la única escritura de
  disco alcanzable por un agente.
- **SPA same-origin**: SvelteKit (`apps/frontend`), rutas `/` y `/reports`.
- **RAG de contexto de empresa**: colección `company-context` sobre ChromaDB con
  embeddings por ollama.
- **Reportes y plots como archivos**: Markdown en `data/assets/reports`, plots SVG en
  `data/assets/plots`.

## Arquitectura de un vistazo

```mermaid
flowchart LR
    SPA["SPA (SvelteKit)"] --> API["Servidor API (hono)"]
    API --> ORQ["Orquestador"]
    ORQ -->|delegación| SUB["Subagentes de dominio"]
    SUB --> HERR["Herramientas (11 por dominio)"]
    HERR --> DI["data-integration"]
    DI --> DUCKDB["DuckDB"]
    DI --> CHROMA["ChromaDB"]
    API --> PG["Postgres"]
```

Nombres de nodos = vocabulario canónico del proyecto. El diagrama completo (incluye
`config`, `kpi-generator`, la escalera de arranque y el flujo SSE) está en
[ARCHITECTURE.md](ARCHITECTURE.md).

## Requisitos

- **Bun 1.3.x** (`packageManager: bun@1.3.10`; nunca npm/pnpm).
- **Docker + compose** para la infraestructura local (Postgres, ChromaDB, ollama).
- **ollama con GPU NVIDIA** para el compose de desarrollo (los embeddings usan el
  transporte ollama del conf; el modelo va en la sección §Configuración).

## Instalación

```bash
bun install
```

El `.env` es **un único archivo** en la raíz; `apps/server/.env` es un **symlink** a él y
NO está en git — el paso es obligatorio: sin el symlink, Bun no carga `.env` desde el
cwd `apps/server` y el arranque en modo servidor falla primero nombrando
`AGENTBI_API_TOKEN`:

```bash
cp .example_env .env
$EDITOR .env                                 # AGENTBI_API_TOKEN viene VACÍO en la plantilla
ln -s ../../.env apps/server/.env
```

Infraestructura local y esquema de Postgres (**antes del primer arranque**; el arranque no
aplica migraciones Prisma):

```bash
bun run infra:start
bun run db:migrate:prod    # en lugar de eso, db:migrate:dev contra el dev compose si ese es su flujo habitual de desarrollo
ollama pull embeddinggemma # modelo de embeddings del conf tracked; solo la primera vez
```

## Configuración

Estado de las claves del `.env` raíz, por perfil de uso (verificado contra el código; la
evidencia con `file:line` vive en
[`docs/research/env-key-set-per-profile.md`](docs/research/env-key-set-per-profile.md)):

| Clave | Consulta (servidor / CLI) | Generación (`--force-*`) | Despliegue | Nota |
|---|---|---|---|---|
| `AGENTBI_API_TOKEN` | **Solo modo servidor** | solo servidor | REQUERIDA | vacía en la plantilla → fallo duro nombrándola; `[A-Za-z0-9._~+/-]` |
| `DATABASE_URL` | **REQUERIDA** | REQUERIDA | REQUERIDA (`host: postgres`) | única clave de Postgres que lee la app; también en `--cli` |
| `GOOGLE_API_KEY` | **REQUERIDA** | REQUERIDA | REQUERIDA | orquestador = google (conf) |
| `OPENCODE_API_KEY` | **REQUERIDA** | REQUERIDA | REQUERIDA | subagentes + reportWriter = zen (conf); doble para kpiGenerator en generación |
| `CONFIG_ROOT` | REQUERIDA en la práctica | REQUERIDA en la práctica | REQUERIDA en la práctica | sin ella, `conf.yaml` falta → fallo duro del arranque nombrando la ruta |
| `PORT` | OPCIONAL → 3000 | OPCIONAL | vacía o 3000 | valor inválido → throw nombrando `PORT` |
| `DUCKDB_PATH` | OPCIONAL | (uso) | OPCIONAL | default `<cwd>/data/bi.db` |
| `OPS_SCHEMA_PATH` / `OPS_EXCEL_PATH` | OPCIONAL (boot) | OPCIONAL | OPCIONAL | necesarias solo para `db:ops:import` (defaults del package script) |
| `DOCS_IMPORT_PATH` | OPCIONAL (boot) | OPCIONAL | OPCIONAL | para `db:docs:import` |
| `PROMPTS_PATH` / `SKILLS_PATH` | OPCIONAL | OPCIONAL | OPCIONAL | fallback a los árboles tracked `src/agents/{prompts,skills}` |
| `CHROMA_HOST` / `CHROMA_PORT` / `CHROMA_TLS` | OPCIONAL → `localhost`/`8000`/`false` | OPCIONAL | OPCIONAL (compose fija `CHROMA_HOST=chroma`) | Chroma debe estar corriendo para las llamadas de datos |
| `OLLAMA_BASE_URL` | OPCIONAL → `localhost:11434` | OPCIONAL | la compose inyecta `http://ollama:11434` | no está en la plantilla `.example_env` |
| `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` | NO USADA por la app | — | REQUERIDAS (provisionan el servicio postgres) | solo compose |
| `OLLAMA_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DATABASE_PROVIDER`, `LANGSMITH_*`, `CHROMA_DATABASE` | NO USADA | NO USADA | NO USADA | líneas muertas de la plantilla (`CHROMA_DATABASE` no tiene lector en ningún código) |

Rutas de la plantilla (todas relativas al cwd):

| Clave | Significado | Valor de plantilla |
|---|---|---|
| `CONFIG_ROOT` | carpeta de configuración (`conf.yaml` dentro; `kpis/` derivada) | `../../data/config` |
| `DUCKDB_PATH` | archivo DuckDB | `../../data/duckdb/bi.db` |
| `OPS_SCHEMA_PATH` / `OPS_EXCEL_PATH` | entradas del import operativo | `../../data/import/…` |
| `DOCS_IMPORT_PATH` | entradas del import de contexto de empresa | `../../data/import/company-context/` |
| `PROMPTS_PATH` / `SKILLS_PATH` | montajes de prompts/skills | `../../data/config/{prompts,skills}` |

⚠️ Ejecutar los comandos desde `apps/server` (cwd documentado): todas las rutas resuelven
`../../data` contra el cwd, y desde la raíz del repo caerían dos niveles por encima del
proyecto. El arranque loggea la línea `Metric layer root:` que permite verlo.

Embeddings: el `conf.yaml` **tracked** declara `embeddings: { provider: ollama, model:
embeddinggemma }` — sin clave de env; si el conf no tuviera la sección, ChromaDB usaría
su embedding por defecto (descarga ~86 MB de ONNX en el primer uso).

## Datos

```bash
bun run db:ops:import     # datos operacionales → DuckDB (desde ../../data/import)
bun run db:docs:import    # docs de contexto de empresa → Chroma (colección company-context)
```

**Un solo escritor**: parar el servidor antes de importar (DuckDB). Los imports también
envían el latido a ChromaDB — con la infraestructura levantada.

La capa métrica está **en git** (`data/config/kpis/`): un clon fresco
arranca SIN generar. Regeneración solo por banderas de
`bun run start`:

- `--force-kpi-gen` — regenera los KPIs (peldaño 2; archiva `kpis/` a `layer.bak/`).
- `--force-domain-gen` — cascada completa: archiva ambos directorios y regenera catálogo
  + KPIs (peldaños 1 y 2, prescindiendo de leer la capa).

## Uso

| Modo | Comando | Qué produce |
|---|---|---|
| Servidor + SPA (predeterminado) | `bun run start` (cwd `apps/server`) | hono API en `:3000`, SPA same-origin bajo `/`, SSE streaming, REST de sesiones |
| REPL interactivo | `bun run start -- --cli` | loop de preguntas por stdin/stdout |
| Una pregunta (one-shot) | `bun run start -- --ask "<pregunta>"` | la única respuesta por stdout |

SPA: rutas `/` y `/reports`; en desarrollo, la SPA vive en `apps/frontend`
(`bun run dev` — Vite en 5173 con proxy `/api` → `:3000`). El ciclo
pregunta→SSE (un solo stream por pregunta, `: ping` entre eventos) y el contrato
REST/SSE están en [ARCHITECTURE.md](ARCHITECTURE.md).

## Pruebas

```bash
bun run test                     # los 5 paquetes del workspace (config, data-integration, kpi-generator, frontend, server)
bun --filter=<pkg> run test      # un paquete (SIEMPRE con `run`); `bun --filter=<pkg> test` barre TODO el workspace
bun run check-types              # typecheck es verde en los cuatro paquetes (config, data-integration, kpi-generator, server)
bun --filter=frontend run check  # el gate del frontend es svelte-check (sin script check-types)
```

Sin linter (`bun run lint` es un no-op: ningún paquete lo define) y sin CI; la ronda de
tests del workspace es el único mecanismo de control general. (`format:check` falla hoy
en todo el repo por un mismatch preexistente de versión del schema de Biome; nada del
repo está formateado con verificación. Ver §Limitaciones.)

## Estructura del proyecto

```
apps/
  frontend/          # SPA SvelteKit (rutas / y /reports; adapter-static)
  server/            # servidor, agentes, boot, persistencia; entrada: src/main.ts
packages/
  config/            # contrato, lector y escritor de la capa métrica (ConfigLoader, zod, SQL safety)
  kpi-generator/     # mitad LLM de la capa (Stage A catálogo + Stage B KPIs)
  data-integration/  # capa de datos agnóstica: DuckDB + ChromaDB, referencias
data/
  config/            # conf.yaml (carpeta CONFIG; requerido para arrancar) + kpis/ (capa métrica, EN GIT)
  duckdb/ assets/ import/   # ignorados: estado e inputs mutables
docs/                # conocimiento del proyecto: adr/, specs/, stories/, research/
manual/              # runbook de operador (DEPLOY.md)
ARCHITECTURE.md      # arquitectura del sistema (español)
```

## Despliegue

Stack: `docker-compose.deploy.yml` (app + postgres 18.3 + chroma 1.0.0 + ollama 0.40.3;
la imagen construye la SPA in-image con un gate de tripwire sobre los assets
inmutables). Un único bind mount `./data:/app/data` y ciclo de vida por comandos one-shot
explícitos (migraciones, imports con la app parada, regeneración). El runbook completo
está en [`manual/DEPLOY.md`](manual/DEPLOY.md).

## Limitaciones conocidas

- Sin linter, sin formateo verificado, sin CI.
- `/api/health` es una sonda de vida solo de Postgres (sin token; 200 NO prueba que el
  esquema esté migrado — lo prueba el REST de sesiones).
- ChromaDB caído NO rompe el arranque normal (con la capa versionada en git): la primera
  llamada a una herramienta de datos falla nombrando `host:port`; un arranque generador
  (`--force-*` / arranque en frío) sí necesita ChromaDB y falla si está caído.
- Un solo escritor: los imports corren con el servidor parado (DuckDB); la salud de
  Postgres degradada tras una caída se recupera reiniciando también el contenedor app.
- La generación de la capa consume llamadas LLM de pago (un presupuesto de 30 abarca
  ambos peldaños).

## Dónde seguir

- [ARCHITECTURE.md](ARCHITECTURE.md) — arquitectura del sistema (español).
- [manual/DEPLOY.md](manual/DEPLOY.md) — runbook de despliegue (español).
- [AGENTS.md](AGENTS.md) — guía profunda para agentes (mapa de módulos, comandos,
  gotchas — inglés).
- [docs/PROJECT.md](docs/PROJECT.md) y [docs/adr/](docs/adr/) — definición de proyecto y
  decisiones de arquitectura.
