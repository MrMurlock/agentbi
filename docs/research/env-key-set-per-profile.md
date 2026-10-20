# Research: verified minimal env key set per usage profile

## Question

Which env keys are genuinely REQUIRED / OPTIONAL / UNUSED per usage profile, verified
against code (not AGENTS.md prose), so a README rewrite documents a setup path that works
on a fresh clone. Profiles: (a) fresh-clone dev query with the tracked layer, no
generation; (b) generating boot (`--force-kpi-gen` / `--force-domain-gen`); (c) deploy via
`docker-compose.deploy.yml`.

## Boot order (the spine every REQUIRED claim hangs on)

`apps/server/src/main.ts`, module top level, in order:

1. `entryMode(argv)` → server unless `--cli`/`--ask` (serve.ts:42-44).
2. Server mode: `apiTokenFrom(process.env)` FIRST — main.ts:69-70.
3. `DATABASE_URL` guard — main.ts:72-84.
4. `resolvePaths()` — main.ts:86.
5. `new ConfigLoader(paths.root, paths.confRoot)` — main.ts:95.
6. `openDataLayer(...)` — main.ts:96-99 — **constructs only, contacts nothing**
   (data-access.test.ts:63-66: "constructing one contacts nothing … engines open on first use").
7. `boot(...)` — main.ts:101-105 — conf guard, ladder; a stage's LLM is created only
   inside a stage that runs (boot.ts:92-99).
8. `openPersistence({databaseUrl})` — main.ts:107 — `await saver.setup()` connects to pg
   (persistence/index.ts:103).
9. Three chat models built unconditionally — subagents main.ts:115, orchestrator
   main.ts:121, reportWriter main.ts:124 — **before** the entry branch (main.ts:151), so
   `--cli` pays them too.
10. Entry branch: server → `startServer`; cli → REPL.

## Findings

### 1. Token: HARD FAIL naming the key (no default, no warn-and-disable)

- `apiTokenFrom` (serve.ts:63-81): empty/unset → `throw new Error("AGENTBI_API_TOKEN is
  not set: … Copy the root .example_env into .env and fill it in.")` (serve.ts:64-71).
  Out-of-hono-charset token → second throw naming key + charset (serve.ts:72-79,
  `TOKEN_CHARSET = /^[A-Za-z0-9._~+/-]+$/` :61).
- Called as the FIRST thing in server mode: main.ts:69-70 (before DATABASE_URL guard,
  before data layer, before boot).
- Defense in depth: `buildApp` throws on an empty `deps.token` (app.ts:151-155).
- `--cli` / `--ask` pay no token (main.ts:69-70 conditional; serve.ts:8-10).
- `.example_env:5` ships `AGENTBI_API_TOKEN=""` → copying it without editing = hard fail
  on `bun run start` (server mode).
- **`/api/health` does NOT require the token**: registered BEFORE the bearer gate
  (app.ts:162-164 health, app.ts:165 `app.use("/api/*", bearerAuth({token}))`), pinned by
  health.test.ts:38-43 ("200 WITHOUT a token"). Body: 200 `{status:"ok",postgres:"ok"}` or
  503 `{status:"degraded",postgres:<coarse class>}` (health.ts:54-65).

### 2. Query-time keys (tracked conf, no generation)

Tracked `data/config/conf.yaml:3-15`:

| role | provider | model | constructed at | key read | throw |
|---|---|---|---|---|---|
| orchestrator | google | gemini-3.5-flash-lite | main.ts:121 | `GOOGLE_API_KEY` (chat-model.ts:137) | chat-model.ts:84-90 `envKey`: "`<KEY>` is not set: provider credentials live in .env, never in conf.yaml." (throw :87) |
| subagents | zen | mimo-v2.5 | main.ts:115 | `OPENCODE_API_KEY` (chat-model.ts:125) | same `envKey` :87 |
| reportWriter | zen | mimo-v2.5 | main.ts:124 | `OPENCODE_API_KEY` (chat-model.ts:125) | same `envKey` :87 |
| kpiGenerator | zen | mimo-v2.5 | NOT constructed at query time (only its model id, boot.ts:439) | — (paid only when a stage runs) | — |

- `envKey` treats empty string as missing (chat-model.ts:85-89). Construction is eager at
  startup, network-lazy (chat-model.ts:94-98, 114-143).
- ollama role (not in tracked conf) reads NO key (chat-model.ts:138-141).
- Providers enum: `["zen","google","ollama"]` (kpi.schema.ts:242); `llm:` required with all
  four roles (kpi.schema.ts:355-367), `kpiGenerator.provider` must be `"zen"`
  (kpi.schema.ts:364-367).
- **Genuinely REQUIRED for a normal `bun run start` query with the tracked conf:
  `GOOGLE_API_KEY` + `OPENCODE_API_KEY`** (plus token, DATABASE_URL, CONFIG_ROOT — §5).
  `OPENCODE_API_KEY` doubles as the reportWriter/subagents key; there is no third key.

### 3. Generation-time keys

- `realDeps.createLlm = (model) => createZenClient(...)` (boot.ts:588) — zen is the only
  transport; invoked inside `runStageA`/`runStageB` only (boot.ts:301, 349), i.e. lazily
  when a stage runs (boot.ts:92-99).
- `createZenClient` → `readApiKey` → `process.env.OPENCODE_API_KEY`; missing/empty →
  `throw new Error("OPENCODE_API_KEY is required: a pilot that did not run is worth
  reporting, not faking")` (packages/kpi-generator/src/llm.ts:78-86). Zen base URL
  `https://opencode.ai/zen/go/v1` (llm.ts:61).
- Model id comes from conf `llm.kpiGenerator.model` (boot.ts:439); provider is
  schema-forced zen — `GOOGLE_API_KEY`/`LLM_MODEL` are not consulted by generation.
- A generating boot ALSO needs §2's keys (chat models built after boot, main.ts:115-124)
  and, in server mode (no `--cli`), the token.
- Generation touches the data layer (data context probes) → first facade op → chroma
  heartbeat (see §6) ⇒ chroma must be reachable for generation.
- Failure stickiness: log written on throw (boot.ts:254-268, 312, 368); empty layer +
  `generated.log` → hard boot failure naming recoveries (boot.ts:524-536); Stage B failure
  fails the boot (boot.ts:553-559).

### 4. Embeddings

- Tracked `data/config/conf.yaml:24-26`:
  ```yaml
  embeddings:
    provider: ollama
    model: embeddinggemma
  ```
- `apps/server/config.example/conf.example.yaml:93-95` (COMMENTED OUT):
  ```yaml
  # embeddings:
  #   provider: ollama
  #   model: embeddinggemma-2
  ```
  plus comment `:89` "OPERATOR STEP: `ollama pull embeddinggemma-2`" and `:73`
  "embeddinggemma-2 must be pulled". **Trap confirmed**: example says `embeddinggemma-2`,
  tracked conf says `embeddinggemma`; tracked conf's own comment acknowledges it
  (conf.yaml:22-23). README deploy pulls `embeddinggemma` (README:139), consistent with
  the tracked conf.
- Conf WITH the section → `new OllamaEmbeddings({model, maxRetries:1, fetch})`
  (embeddings.ts:73-78). **No env key is read by app code.** Host = the lib's
  `http://localhost:11434` default, overridable by the LIB's `OLLAMA_BASE_URL`
  (embeddings.ts:56-58; embeddings.integration.test.ts:19 reads
  `process.env.OLLAMA_BASE_URL ?? "http://localhost:11434"`).
- **Ollama is reachable with zero keys** (chat-model.ts:138-141 "No key: Ollama is
  self-hosted"; no apiKey passed to OllamaEmbeddings).
- Failure posture: never at boot (construction contacts nothing — data-access.test.ts:74-92
  pins the EF is never fired at construction); at first `generate` →
  `"Embedding failed for model '<m>' at '<host>' — is ollama running, and is the model
  pulled?"` (embeddings.ts:96-99).
- Conf WITHOUT the section → `undefined` → chroma's DefaultEmbeddingFunction (86 MB ONNX
  first use) (embeddings.ts:69-72).
- `EMBEDDING_PROVIDERS = ["ollama"]` (kpi.schema.ts:255).

### 5. Paths/env defaults (resolve-paths.ts)

| key | required? | default | evidence |
|---|---|---|---|
| `CONFIG_ROOT` | **effectively required** | `<cwd>/config` | resolve-paths.ts:151. From cwd `apps/server` that misses the tracked conf → boot guard throws `"conf.yaml is missing at '<cwd>/config' — author it with the required llm: section …"` (boot.ts:405-410), BEFORE any mkdir (boot.ts:444 is step 3, guard is step 2) ⇒ no wrong-path generation, a hard fail naming confRoot. `.example_env:31` sets `../../data/config`. |
| `DUCKDB_PATH` | optional | `<cwd>/data/bi.db` | resolve-paths.ts:155 (`configured()` treats `""` as unset, :122-128) |
| `OPS_SCHEMA_PATH` / `OPS_EXCEL_PATH` | optional for boot; inputs for `db:ops:import` | `undefined` in app code | resolve-paths.ts:156-157; missing → script throws naming them (import-ops-data.ts:37-49); the package script supplies `../../data/import/…` defaults (apps/server/package.json:14) |
| `DOCS_IMPORT_PATH` | same, for `db:docs:import` | `undefined` | resolve-paths.ts:158; script default apps/server/package.json:15 |
| `PROMPTS_PATH` / `SKILLS_PATH` | optional | tracked `src/agents/{prompts,skills}` | resolve-paths.ts:165-166; both `data/config/prompts` and `data/config/skills` exist tracked (glob) |
| `PORT` | optional | **3000**; empty = default; non-numeric/out-of-range → `throw "PORT is not a valid port: '<raw>'."` | serve.ts:31 (`DEFAULT_PORT = 3000`), :84-94 (throw :91); serve.test.ts:64-78 |

Fresh clone without `data/import/` (root .gitignore:50 `/data/import/`): boot/serving is
unaffected (tracked layer serves); `db:ops:import` fails reading the missing files
(`Bun.file(schemaPath).text()` / `Bun.file(excelPath).arrayBuffer()`, import-ops.ts:77,81)
and `db:docs:import` scans an absent dir. Not env failures — file failures.

### 6. Postgres / Chroma env

Postgres:

- App reads ONLY `DATABASE_URL` (main.ts:72-84; throw at :80-83 `"<key> is not set —
  persistence … Copy root .example_env into .env …"`). Prisma CLI config:
  `apps/server/prisma.config.ts:12 url: process.env.DATABASE_URL`. **`POSTGRES_*` are read
  by zero app files** (grep over `apps/server` src: no hits); they provision the compose
  services — dev: `docker-compose.yml:36-40,44` (interpolated from the root `.env`),
  deploy: `env_file: .env-deploy` on the postgres service (docker-compose.deploy.yml:59,
  healthcheck `pg_isready -U $$POSTGRES_USER` :63).
- Postgres down at boot → hard fail: `openPersistence` awaits `saver.setup()`
  (persistence/index.ts:89,103) — connection error propagates out of main.ts:107.
  pg pool `connectionTimeoutMillis: 5000` (persistence/index.ts:55,89).
- Prisma migrations are NOT applied by boot (only langgraph's idempotent `setup()`,
  persistence/index.ts:7-11): `Session` needs `db:migrate:dev`/`db:migrate:prod`
  (root package.json:20-22; README:119-136 deploy runbook).

Chroma:

- Client env read: `CHROMA_HOST` / `CHROMA_PORT` / `CHROMA_TLS` only
  (packages/data-integration/src/v2/config/index.ts:45-47); defaults `localhost` / `8000`
  / `false` (config/schema.ts:14-16). **`CHROMA_DATABASE` has no reader anywhere**
  (grep: only .example_env:48 + docs; rag-s2 story docs/stories/rag-s2-conf-embeddings.md:80
  records CHROMA_DATABASE/CHROMA_SSL as dead lines) ⇒ stale template entry.
- **Chroma down at boot: NOT boot-fatal on the tracked-layer path** — no facade operation
  runs before serve (openDataLayer constructs only: data-access.test.ts:63-66; boot's skip
  path reads config only: boot.ts:513-518; agent runtime construction reads config only:
  agent-runtime.ts:214). CONFLICT: data-access.ts:10-14 header claims "opens both engines
  eagerly, so a ChromaDB that is not running fails startup", and AGENTS.md repeats it; the
  mechanism actually is: `strictEngines: true` eagerly CREATES the ChromaVectorEngine
  (facade.ts:158-160; data-access.ts:40) and EVERY facade op runs `ensureInitialized` →
  `vector.initialize()` → `client.heartbeat()` (facade.ts:165-182;
  vector-engine.ts:78) ⇒ chroma down = first data-layer tool call (any tool, including
  DuckDB-only ones) fails with `InitializationError("Failed to initialize Chroma engine at
  localhost:8000")` (vector-engine.ts:82-88). Consequences: generation/import fail at
  their first data op; a serving tracked-layer boot comes up and tools fail per call.
  health.ts:16-18 ("ChromaDB and DuckDB open lazily on first use") agrees with the code.

### 7. PORT

Default **3000** when unset/empty (serve.ts:31, 84-88); invalid values throw naming `PORT`
(serve.ts:90-92). Deploy compose maps `"3000:3000"` (docker-compose.deploy.yml:17-18), so
`.env-deploy` must leave PORT empty or 3000.

## Per-profile key tables

### (a) Fresh clone, dev query, tracked layer, NO generation (`cd apps/server && bun run start`)

| key | status | evidence |
|---|---|---|
| `AGENTBI_API_TOKEN` | **REQUIRED** (non-empty, charset `[A-Za-z0-9._~+/-]`); `.example_env` ships it empty → must be filled | main.ts:69-70; serve.ts:64-71 (throw :66-71), charset :72-79; empty-defense app.ts:151-155 |
| `DATABASE_URL` | **REQUIRED** (must point at a reachable pg; guard checks `undefined` only) | main.ts:72-84 (throw :80-83); openPersistence connect+setup persistence/index.ts:89,103 at main.ts:107 |
| `GOOGLE_API_KEY` | **REQUIRED** (conf orchestrator=google) | conf.yaml:4-6; main.ts:121 → chat-model.ts:137 → throw chat-model.ts:87 naming the key |
| `OPENCODE_API_KEY` | **REQUIRED** (conf subagents + reportWriter = zen) | conf.yaml:7-15; main.ts:115,124 → chat-model.ts:125 → throw chat-model.ts:87 |
| `CONFIG_ROOT` | **REQUIRED in practice** (unset → default `<cwd>/config` misses the tracked conf → boot hard-fails naming confRoot) | resolve-paths.ts:151; boot.ts:405-410 |
| `PORT` | OPTIONAL → 3000 | serve.ts:31,86-88 |
| `DUCKDB_PATH` | OPTIONAL → `<cwd>/data/bi.db` (template: `../../data/duckdb/bi.db`) | resolve-paths.ts:155 |
| `OPS_SCHEMA_PATH`/`OPS_EXCEL_PATH`/`DOCS_IMPORT_PATH` | OPTIONAL for boot; needed only by the import scripts (package-script defaults supply them) | resolve-paths.ts:156-158; package.json:14-15; import-ops-data.ts:37-49 |
| `PROMPTS_PATH`/`SKILLS_PATH` | OPTIONAL (tracked fallbacks) | resolve-paths.ts:165-166 |
| `CHROMA_HOST`/`CHROMA_PORT`/`CHROMA_TLS` | OPTIONAL → localhost/8000/false; chroma must nevertheless be RUNNING for any data-layer tool call | data-integration config/index.ts:45-47, schema.ts:14-16; facade.ts:165-182 |
| `OLLAMA_BASE_URL` | OPTIONAL → lib default localhost:11434; ollama must be RUNNING + `embeddinggemma` pulled for `search_company_context` (query-time embedding) | embeddings.ts:56-58, 96-99; conf.yaml:24-26 |
| `POSTGRES_DB`/`USER`/`PASSWORD`/`PORT` | OPTIONAL for the app (dev compose interpolation only) | docker-compose.yml:36-40,44; no app reader |
| `LANGSMITH_*` | OPTIONAL (LangChain lib opt-in; no app reader) | grep: only .example_env |
| `OLLAMA_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DATABASE_PROVIDER`, `CHROMA_DATABASE` | **UNUSED by any code** | repo grep: only .example_env (CHROMA_DATABASE also in docs prose; declared dead in rag-s2 story:80) |
| (infra, not env) | postgres up; `db:migrate:dev` before session REST; chroma up for tool calls; ollama up for RAG; frontend build optional (one stderr warn, serve.ts:134-139) | persistence/index.ts:7-11; README:119-136; serve.ts:112-125 |

### (b) Generating boot (`bun run start -- --force-kpi-gen` / `--force-domain-gen`)

| key | status | evidence |
|---|---|---|
| all of (a) | still REQUIRED (chat models built after boot regardless; token unless `--cli`) | main.ts:115,121,124; :69-70 |
| `OPENCODE_API_KEY` | **REQUIRED inside boot too** — throws `"OPENCODE_API_KEY is required: …"` naming the key, but only when a stage actually runs | boot.ts:588 → llm.ts:78-86 (throw :81-84); laziness boot.ts:92-99; stage call sites boot.ts:301,349 |
| `GOOGLE_API_KEY` | still REQUIRED even for a `--cli` regen one-shot (orchestrator built post-boot) | main.ts:121 before entry branch :151 |
| (infra) | chroma + duckdb reachable (generation's first data op heartbeats chroma); OPENCODE Zen endpoint reachable | facade.ts:165-182; llm.ts:61 |
| NOT required | `LLM_MODEL` (model id is conf's, boot.ts:439); `GOOGLE_API_KEY` for the generation calls themselves | boot.ts:439; kpi.schema.ts:364-367 |

### (c) Deploy (`docker-compose.deploy.yml` + `.env-deploy` from `.example_env`)

Compose-injected (not your `.env-deploy`): `OLLAMA_BASE_URL=http://ollama:11434`
(compose:23), `CHROMA_HOST=chroma` (compose:26); `env_file: .env-deploy` on app (:19) and
postgres (:59). App `env_file` supplies everything else. `PORT` empty → 3000 → matches
`3000:3000` (:17-18).

| key | status | evidence |
|---|---|---|
| `AGENTBI_API_TOKEN` | **REQUIRED** | serve.ts:66-71 |
| `DATABASE_URL` @ `postgres:5432` (host `postgres`, not localhost) | **REQUIRED** | main.ts:80-83; README:84 |
| `GOOGLE_API_KEY` + `OPENCODE_API_KEY` | **REQUIRED** (tracked conf roles; also for the regen one-shot) | chat-model.ts:87,125,137; README:180-182 |
| `CONFIG_ROOT=../../data/config` (+ other cwd-relative path keys) | **REQUIRED in practice** (WORKDIR /app/apps/server) | resolve-paths.ts:151; boot.ts:405-410; compose:27-37 comment |
| `POSTGRES_DB`/`POSTGRES_USER`/`POSTGRES_PASSWORD` | **REQUIRED** (provision the postgres service; compose interpolation does NOT read env_file, direct injection does — compose:56-59) | docker-compose.deploy.yml:56-63 |
| `POSTGRES_PORT` | UNUSED in deploy (no published port on the postgres service) | compose:54-67 |
| `CHROMA_PORT`/`CHROMA_TLS` | OPTIONAL (8000/false on the compose network) | schema.ts:14-16 |
| `CHROMA_DATABASE`, `OLLAMA_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DATABASE_PROVIDER`, `LANGSMITH_*` | UNUSED | grep (above) |
| migrations | `db:migrate:prod` BEFORE first boot (Session doesn't self-create); health = no token, pg-only | README:119-142; persistence/index.ts:7-11; healthcheck compose:38-45 |

## Interpretation / conflicting evidence

1. **README quickstart is stale on two counts**: it calls `bun run start` an "interactive
   REPL session" and says "No HTTP server yet" (README:22-23, 41-43), while the default
   entry is the API server (serve.ts:42-44); and `cp .example_env .env` leaves
   `AGENTBI_API_TOKEN=""` (`.example_env:5`) → the very first `bun run start` hard-fails
   naming the key (serve.ts:66-71) unless the token is edited in. The quickstart also omits
   a Prisma migrate step, so session REST would 500 on an unmigrated pg (Session doesn't
   self-create; boot only runs langgraph `setup()` — persistence/index.ts:7-11).
2. **`apps/server/.env` symlink**: whether it is tracked in git could NOT be verified in
   this session (no shell/git tool; `.gitignore:19` pattern `.env` ignores it at any level;
   AGENTS.md calls it a one-time dev setup step; README:36 instructs creating it). If it is
   absent on a fresh clone, Bun loads no `.env` at cwd `apps/server` → the token guard fires
   first — README's `ln -s ../../.env apps/server/.env` step is load-bearing.
3. **`data-access.ts` header vs tests**: the "fails startup" claim (data-access.ts:10-14)
   conflicts with data-access.test.ts:63-66 and health.ts:16-18; the code path supports
   "first use", not "startup" (facade.ts:165-182). Treat "chroma down = boot failure" as
   NOT established; "chroma down = every data tool fails at first use (strictEngines makes
   even DuckDB-only tools heartbeat chroma)" as established.
4. **`DATABASE_URL=""`** (empty, not unset) passes main.ts:72-84 (checks `undefined` only,
   unlike the repo's empty-is-missing posture) — behavior of the resulting empty
   connection string was not tested; the template ships it filled (.example_env:22).
5. Key-count drift in docs: deploy compose comment says "the five cwd-relative path keys"
   (docker-compose.deploy.yml:8), README says seven (README:81); `.example_env` has seven
   path keys (lines 31-42).

## Recommendation (for the README rewrite, not a project decision)

The verified minimal set for profile (a) is: `AGENTBI_API_TOKEN` (edited in),
`DATABASE_URL`, `GOOGLE_API_KEY`, `OPENCODE_API_KEY`, `CONFIG_ROOT` (+ the six other
path keys as template defaults), with postgres/chroma/ollama up and a
`db:migrate:dev` step; generation adds nothing beyond `OPENCODE_API_KEY` (already in the
set) but requires chroma+duckdb reachable; deploy reduces to the (a) set + `POSTGRES_*`
trio, with `CHROMA_HOST`/`OLLAMA_BASE_URL` supplied by compose.

## Sources

All claims are repository-primary: `apps/server/src/{main.ts,boot.ts,resolve-paths.ts,embeddings.ts,data-access.ts}`,
`apps/server/src/server/{serve.ts,app.ts,routes/health.ts}`,
`apps/server/src/agents/chat-model.ts`, `apps/server/src/{persistence/index.ts,import-ops-data.ts,import-ops.ts}`,
`packages/kpi-generator/src/llm.ts`, `packages/config/src/kpi.schema.ts`,
`packages/data-integration/src/v2/{config/index.ts,config/schema.ts,kernel/facade.ts,engines/chroma/vector-engine.ts}`,
`data/config/conf.yaml`, `apps/server/config.example/conf.example.yaml`,
`.example_env`, `docker-compose.yml`, `docker-compose.deploy.yml`, `README.md`, plus the
pinning suites cited inline (`serve.test.ts`, `health.test.ts`, `data-access.test.ts`,
`boot.test.ts`).
