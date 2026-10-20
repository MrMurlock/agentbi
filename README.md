# agentbiv4

AgentBI: an AI agent that answers BI questions over operational data. The
metric layer — the KPI catalogue and their definitions — is declarative YAML
validated by `packages/config`, produced where absent by paid LLM generation
(`packages/kpi-generator`), and executed over a dataset-checkpoint data layer
(`packages/data-integration`). The agent that serves questions is the server
app's REPL.

## What it is

- **The metric layer** (`data/config/kpis/`): a tracked, hand-authored
  domain catalogue over machine-written KPI files, one per KPI, parameterized
  SQL per KPI.
- **The agent layer** (`apps/server/src/agents/`): a `deepagents` orchestrator
  plus one subagent per catalogue domain, each carrying the six read-only
  reference-native KPI tools plus `search_company_context`; a redactor subagent
  writes reports (`write_report`). Skills: tracked `skills/{analysis,reporting,orchestrating}`
  groups (analysis → domain subagents, reporting → the redactor, orchestrating → the orchestrator),
  mirrored by the `SKILLS_PATH` mount. Prompts are tracked `.md` templates (`PROMPTS_PATH` mount,
  fallback preserved).
- **The entry point**: the server's REPL (`bun run start`), or a one-shot
  `bun run start -- --ask "<question>"`. No HTTP server yet.

## Quickstart

```bash
bun install
bun run infra:start                       # postgres + chromadb (+ ollama, NVIDIA GPU)

# The env (REQUIRED; the metric layer — the catalogue + KPIs + log — ships
# TRACKED inside data/config/kpis/, and conf.yaml sits one level up in the
# CONFIG FOLDER (data/config/conf.yaml — CONFIG_ROOT names the folder); the
# example is the copy source for NEW installs; its guard fails before mkdir):
cp .example_env .env && $EDITOR .env   # the seven cwd-relative path keys included
ln -s ../../.env apps/server/.env      # ONE env file: Bun loads it from the apps/server cwd too

bun run db:ops:import                     # operational data into DuckDB (defaults to ../../data/import/)
bun run db:docs:import                    # company-context docs into Chroma (RAG)

cd apps/server
bun run start                             # interactive REPL session
bun run start -- --ask "how many orders?" # one question, answer on stdout
```

Layer regeneration overrides: `--force-kpi-gen` (re-run KPI generation) and
`--force-domain-gen` (cascade: archive both directories pre-clear and
regenerate the whole layer). Both are `bun run start --` flags.

## Docker deployment (same-origin server + SPA)

Alternate production path: one image runs `bun run start` (WORKDIR
`apps/server`) with the SPA built in-image (bun 1.4.x base), served
same-origin under `/`. The dev `docker-compose.yml` stays for local infra; the
deploy stack is `docker-compose.deploy.yml` (app + pinned postgres 18.3 /
chroma 1.0.0 / ollama 0.40.3). **Every compose command in this section carries
`-f docker-compose.deploy.yml`** — a bare `docker compose ...` silently
targets the dev stack.

### Bootstrap (once, on the deploy host)

```bash
mkdir -p ./data/duckdb ./data/import ./data/assets
# The tracked metric layer ships IN the repo at data/config/kpis/ — the whole
# ./data tree BINDS to /app/data (ONE mount; nothing is copied or baked):
cp .example_env .env-deploy && $EDITOR .env-deploy
```

The tracked `conf.yaml` already carries its `embeddings: {provider: ollama,
model: embeddinggemma}` section AND the state paths the container needs — the
same cwd-relative values dev uses:

```yaml
reports: { path: "../../data/assets/reports" }
plots:   { path: "../../data/assets/plots" }
```

With cwd `/app/apps/server` (WORKDIR) they resolve inside the `/app/data`
mount; no per-host conf edits.

`.env-deploy` needs: the seven cwd-relative path keys (they ship in the root
`.example_env` template — cwd `/app/apps/server` makes them land inside the
`/app/data` mount), `AGENTBI_API_TOKEN` (required for server-mode boot),
`DATABASE_URL` pointing at the compose postgres (`postgresql://<user>:<password>@postgres:5432/<db>?schema=public`
— the hostname is `postgres`, not localhost), the `POSTGRES_DB` /
`POSTGRES_USER` / `POSTGRES_PASSWORD` trio that provisions the postgres
service, and the
conf-bound LLM keys: `OPENCODE_API_KEY` (the zen roles) + `GOOGLE_API_KEY`
(the google orchestrator). Do NOT point `CHROMA_*` at the dev stack —
`CHROMA_HOST: chroma` is set by the compose file itself.

### Upgrading from the three-mount layout (one-time, in place)

An existing deploy host moves in place — no regeneration, no re-import:

```bash
mkdir -p ./data && mv ./config ./data/config   # the operator layer (incl. conf.yaml)
mv ./import-data ./data/import                 # the operator inputs
mkdir -p ./data/duckdb ./data/assets
chmod -R u+rwX ./data                          # (a tracked fresh layer is the recovery if state is lost — the layer ships in git)
```

Then `chown -R 1000:1000 ./data` (uid 1000 = the container `bun` user —
previously only `./config` needed it) and
`docker compose -f docker-compose.deploy.yml up`. The tracked conf already
declares the cwd-relative `reports:`/`plots:` paths and the `.env-deploy` path
keys land inside the mount; boot logs the resolved `Metric layer root:` line —
confirm it names `/app/data/config/kpis`. DuckDB/Postgres state from the old
topology does not migrate automatically: copy `bi.db` (+ `.wal`) to
`./data/duckdb/` while the app is STOPPED if you need it.

### First deploy

```bash
# uid-align the ONE bind mount (container user is uid 1000; a mismatch causes
# EACCES on regen staging — `user:` override is the escape hatch):
chown -R 1000:1000 ./data

# provision the Postgres schema BEFORE first boot (migrations; `db push` retired).
# `Session` does not self-create, so migrate deploy must run before the app boots.
docker compose -f docker-compose.deploy.yml up -d --build postgres

# precondition — history state (`prisma` is NOT on PATH; in-container binary):
docker compose -f docker-compose.deploy.yml run --rm app \
  /app/apps/server/node_modules/.bin/prisma migrate status

docker compose -f docker-compose.deploy.yml run --rm app bun --filter=server run db:migrate:prod

# If `migrate status` shows tables WITHOUT applied history (push-created DB, or
# one the app booted on before any schema step), `db:migrate:prod` FAILS
# `relation already exists` — baseline instead (folder named by `migrate status`;
# today's init folder is 20261019030658_init_migration):
docker compose -f docker-compose.deploy.yml run --rm app \
  /app/apps/server/node_modules/.bin/prisma migrate resolve --applied 20261019030658_init_migration
# confirm with `migrate status` again (init applied, no FAILED row) — the next
# `db:migrate:prod` is then a no-op.

docker compose -f docker-compose.deploy.yml up -d app
docker compose -f docker-compose.deploy.yml exec ollama ollama pull embeddinggemma
curl http://localhost:3000/api/health          # → 200 {"status":"ok","postgres":"ok"} (no token needed)
# note: /api/health is a Postgres-only liveness probe — 200 does NOT prove the
# schema is migrated; sessions REST is the schema check.
```

### Existing databases (baseline)

On the existing dev compose Postgres from the `db push` era, a first
`bun run db:migrate:dev` on an unbaselined DB prompts a destructive RESET — run
the same `migrate resolve --applied` baseline first (from `apps/server` with
`DATABASE_URL` exported). Non-destructive; dev data survives.

### Operational data imports (state is single-writer: app STOPPED, every time)

```bash
docker compose -f docker-compose.deploy.yml stop app
docker compose -f docker-compose.deploy.yml up -d postgres chroma        # heartbeat needs chroma

# ops data (DuckDB) — files under ./data/import (the .env-deploy path keys
# already point there; no -e overrides needed):
docker compose -f docker-compose.deploy.yml run --rm -T app bun --filter=server run db:ops:import

# company-context docs (Chroma) — needs embeddinggemma already pulled:
docker compose -f docker-compose.deploy.yml run --rm -T app bun --filter=server run db:docs:import

docker compose -f docker-compose.deploy.yml up -d app
```

After a postgres outage/restart, the app's own pool is closed fail-loud: the
health route answers `503 {"status":"degraded","postgres":"<coarse class>"}`
(`connection-refused` | `timeout` | `unreachable` | `unknown`) — the full pg
message stays server-side, in the container logs (stderr). Restart the app
container too:
`docker compose -f docker-compose.deploy.yml restart app`.

### Layer regeneration (flag-gated, self-terminating one-shot)

Stop the app first (DuckDB + Postgres single-writer). The one-shot REPL form
carries `-T` AND `< /dev/null` — compose `-T` alone does not close stdin; the
redirect feeds the REPL reader an immediate EOF → exit 0. Prerequisite: the
FULL conf-role key set present in `.env-deploy` (tracked conf:
`OPENCODE_API_KEY` + `GOOGLE_API_KEY` — boot builds all three role models
before the entry branch).

```bash
docker compose -f docker-compose.deploy.yml stop app
docker compose -f docker-compose.deploy.yml run --rm -T app bun run start -- --force-kpi-gen --cli < /dev/null
# (`--force-domain-gen` is the full cascade, same one-shot form)
docker compose -f docker-compose.deploy.yml up -d app
```

A failed regen is sticky (`generated.log`, empty layer = hard boot failure
naming the recovery): `--force-kpi-gen` covers it; the stderr lines of the
one-shot are the observable regen act.


## Layout

- `apps/server/` — the server app: boot's two-rung layer ladder, the agent
  runtime + tools + prompts + REPL. See its [README](apps/server/README.md).
- `packages/config/` — the metric layer's contract, reader and writer.
- `packages/kpi-generator/` — the metric layer's LLM half (Stage A catalogue
  fallback + Stage B KPI generation).
- `packages/data-integration/` — the agent-agnostic dataset-checkpoint data
  layer (DuckDB + ChromaDB), incl. the company-context RAG import.
- `docs/` — project knowledge: `CONTEXT.md`, `adr/`, `specs/`, `stories/`
  (delivery cards incl. the agent-runtime series S1–S4), `research/`.

## Tests

```bash
bun run test                    # all four workspace packages, no CI, no linter
bun --filter=<pkg> run test     # one package (always write `run`)
```

Requirements: Bun 1.3.x (never npm/pnpm); `.env` from the root `.example_env`
(`apps/server/.env` is a symlink to it); `bun run infra:start` before anything
that opens
the data layer. See [AGENTS.md](AGENTS.md) for the agent-facing deep guide and
the known-broken tooling (`format`/`lint` are no-ops or broken).
