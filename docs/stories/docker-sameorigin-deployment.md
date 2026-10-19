# Docker deployment: same-origin server + frontend image with operator lifecycle commands

- Status: Done — SUPERSEDED (in part): Postgres schema provisioning moved from `db push` to Prisma migrations (`migrate deploy` before first boot); see docs/stories/persistence-prisma-migrations.md.

## Outcome

A production Docker image packages the AgentBI server (run from source, WORKDIR
`apps/server`) together with the built frontend SPA — built on the HOST by a
dedicated script and carried into the image as prebuilt artifacts, NOT rebuilt
in-image (see the settled design at the bottom); the server serves the SPA
same-origin through the existing static routes with no frontend changes and no
new application code except the user-approved `/api/health` endpoint. Operators
deploy via a NEW `docker-compose.deploy.yml` (the dev `docker-compose.yml` stays
untouched) and perform the four lifecycle operations as explicit one-shot
container commands against an operator-owned host state: `db:migrate:prod` (Postgres schema — superseded from `db push` by Prisma migrations, run BEFORE first boot), the ops
import, the docs import, and flag-gated KPI/domain regeneration. `.env` keys,
the DuckDB file, reports, plots, and the KPI config layer never enter the image.

Non-goal: dev-infra changes (postgres/chroma/ollama already exist in dev
compose), frontend work, entrypoint-orchestrated lifecycle automation, and any
application behavior change beyond `/api/health`.

## Scenarios

- Given the image was built WITHOUT the host build having run first (`apps/frontend/build` absent from the context), when `docker build` runs, then the `COPY apps/frontend/build` line fails LOUDLY naming the missing source — the image build enforces the ordering contract by construction; no silently missing or unstyled SPA is possible, because the SPA is never produced in the image.
- Given the image is built and `AGENTBI_API_TOKEN` + `DATABASE_URL` are set, when the app container starts, then it serves REST + SSE + files behind the bearer gate AND the SPA at `/` same-origin, and Docker's healthcheck observes `/api/health` returning 200 without a token.
- Given Postgres is unreachable, when `/api/health` is polled, then it answers 503 with `{status: "degraded", postgres: <coarse cause class>}` (`connection-refused` | `timeout` | `unreachable` | `unknown`) while older endpoints would simply have died at boot — the healthcheck observably gates `depends_on`/restart decisions.
- Given a fresh host with `./config` copied from `apps/server/config/`, when `docker compose -f docker-compose.deploy.yml up` runs, then the tracked conf guard, the tracked layer, and the reports/plots/duckdb paths under `/data` serve as-is — cold-start generation only fires if the operator chose an empty layer.
- Given the container is running, when `docker compose -f docker-compose.deploy.yml run --rm app bun --filter=server run db:migrate:prod` executes BEFORE the app's first boot, then Prisma applies the migration history creating the Session tables and the next run's `saver.setup()` seeds the checkpoint bookkeeping — sessions REST works on first deployment (a tables-without-history DB instead needs `prisma migrate resolve --applied <init folder>` — see docs/stories/persistence-prisma-migrations.md).
- Given a FRESH `/data` named volume, when the runtime user (non-root `bun`, uid 1000) first creates the DuckDB file, or `write_report`/`create_plot` first write, then all writes succeed — the image BAKES `/data` pre-owned `bun:bun`, and Docker named-volume first-init copies image content + ownership into an empty named volume — EACCES is structurally excluded for named volumes, and the /api/health Postgres-only probe (R7) therefore never masks a state-write failure mode.
- Given `./config` and `./import-data` host dirs bind-mounted with a uid NOT matching the container user (uid 1000 by default), when in-container writes target the config mount (R6 regen staging siblings, R5 ownership) or the import inputs, then they fail with EACCES — the runbook names the uid-alignment prerequisite (host-side `chown -R 1000:1000` or match the operator uid) and the compose `user:` override as the escape hatch.
- Given `./import-data` holds the schema SQL and the ops Excel (env vars point into it), when `docker compose -f docker-compose.deploy.yml run --rm -T app bun --filter=server run db:ops:import` runs with the app STOPPED, then the idempotent import completes (Chroma heartbeat requires the compose chroma up) and the failure path is the script's own exit 1.
- Given a fresh deployment whose copied conf carries `embeddings: {provider: ollama, model: embeddinggemma}` (the tracked conf's exact model name) and a fresh ollama data volume, when the docs import runs WITHOUT the named `ollama pull embeddinggemma` step, then the import FAILS model-not-found (the import builds the EF from conf) and `search_company_context` degrades at query time; WITH the pull step run ahead of the import, ingest completes. Dropping the embeddings section from the copied conf is NOT the escape — it de-stamps the existing `company-context` collection into a two-models hazard.
- Given the app container is STOPPED and `/data/bi.db` is populated with the key set the conf's `llm:` roles need (with the tracked conf: `OPENCODE_API_KEY` for the zen roles + `GOOGLE_API_KEY` for the google orchestrator — main.ts builds ALL THREE role models before the entry branch, so the one-shot pays for every configured role), when `docker compose -f docker-compose.deploy.yml run --rm -T app bun run start -- --force-kpi-gen --cli < /dev/null` runs, then the boot ladder performs the regeneration into the host-mounted config (staging siblings + `layer.bak` land inside the mount), the REPL immediately reads EOF and returns exit 0 — the process TERMINATES on its own, releases the Postgres pool and the /data file, and `--rm` removes the container; the ladder's stderr lines are the observable regen act.
- Given reports and plots dirs do not exist under `/data`, when the redactor first writes a report or the first `create_plot` runs, then both tools' write-time `mkdir -p` creates them — first-write bootstrap needs no operator step and no code change, and the named-volume ownership decision makes the mkdir itself writable.

## Constraints

- glibc base only: chromadb@3.5 native bindings have no musl variants (onnxruntime-node/sharp prebuilds) → NO alpine; `oven/bun` **debian** variants, exact tag left as a pin.
- `staticBuild` resolves `<cwd>/../frontend/build`, NOT env-overridable → WORKDIR must be `apps/server` and the image must preserve the monorepo layout (`/app` = repo root).
- Build context contains live secrets and live state (root + apps/server `.env`, `apps/server/data/bi.db`+WAL, `reports/`, `plots/`, `node_modules`, `.turbo`, `apps/server/config/`) → a MANDATORY `.dockerignore`; the config layer is NEVER baked (R5).
- Docker single-writer rules carried into the docs: stop-app → import/regen → start (DuckDB single-writer; Chroma lazy first-call, contacted by both imports and generation but not by plain boot; Postgres IS contacted at boot — `startServer`'s container must depend on a healthy postgres).
- Sticky generation failure (`generated.log`, empty-layer hard boot failure) is a deployment-state fact; the recovery commands are the flags per R6, documented in the operator sequence, not code.
- Skills root is baked read-only (`cwd/src/agents/skills`, no override) — the image must carry it; no skill volumes.
- Prisma: generate is offline (WASM, devDependency, no DATABASE_URL); the Postgres schema is provisioned by Prisma MIGRATIONS (`migrate deploy`, run BEFORE first boot — `db push` retired, see persistence-prisma-migrations.md); `Session` does NOT self-create → `migrate deploy` required; `saver.setup()` is idempotent against a migrated database and self-creates the checkpointer bookkeeping.
- `/api/*` is bearer-gated by one `app.use("/api/*", bearerAuth(...))` line in `buildApp`; static assets are NOT gated (test-pinned). The health route must register BEFORE that gate line and MUST NOT become the SPA-shell wildcard's job.
- User decision: `/api/health` is the ONLY approved application code change. Any further app-side change needs explicit approval (none is needed — see the mkdir finding below). The user-approved health HARDENING is likewise recorded: the 503 body carries a coarse cause class (`connection-refused`/`timeout`/`unreachable`/`unknown`) — the raw pg message goes to stderr only — and the shared pool gains a 5s connect timeout (`PG_CONNECT_TIMEOUT_MS` in `src/persistence/index.ts`, bounding connect-establishment only, never query duration).
- Container runs non-root (`bun`, uid 1000, oven/bun's stock user); writable state is OWNED, not hoped for: `/data` is pre-created and pre-owned in the image so a FRESH named volume inherits that ownership via Docker's first-init copy (bind mounts are NOT covered — uid alignment on `./config` and `./import-data` is an operator prerequisite, `user:` override the escape hatch).
- The tracked conf's embeddings section is CONTRACT: `embeddings: {provider: ollama, model: embeddinggemma}` — the compose ollama must have that model pulled BEFORE the docs import or the first context search; the pull is a named runbook step, not an operator's guess.
- Lifecycle commands that self-terminate are the only documented one-shots: the REPL-EOF argv form (`-- … --force-kpi-gen --cli` with `-T` AND `< /dev/null` — compose `-T` alone does NOT close stdin, so the /dev/null redirect is what feeds the reader an immediate EOF → exit 0, verified `runRepl` EOF contract) — the bare server-mode form never terminates and is not documented anywhere.
- The SPA is built ON THE HOST, never in-image: `docker/build-frontend.sh` (surfaced as root script `bun run build:frontend:prod`) clean-builds `apps/frontend` (`rm -rf apps/frontend/build && bun --filter=frontend run build`) and runs the tripwire `docker/check-immutable-assets.mjs` (bun-executed) so only a verified build leaves the script with exit 0. The Dockerfile's builder stage NO LONGER builds the frontend and NO LONGER applies the kit-fork patch (`docker/patch-kit-fork.js` is DELETED — dead once nothing builds the SPA in-image; confirmed nothing else references it outside historical story-prose and the AGENTS.md Docker section). The runtime stage `COPY`s the prebuilt output: `COPY --chown=bun:bun apps/frontend/build /app/apps/frontend/build` — placed AFTER the `COPY --from=build /app /app` line so it overwrites any context-carried copy with deliberate intent, and a missing context source fails the docker build loudly (the ordering contract's mechanism).
- Context carry is the ONE chosen mechanism (no staging path, no negation games): `.dockerignore` drops the `apps/frontend/build` exclusion (it becomes a deliberately carried deterministic artifact — no secrets, no operator state) while `apps/frontend/.svelte-kit` stays excluded; staleness is bounded by the runbook ordering (always run `build:frontend:prod` immediately before `docker build`) and by the tripwire, which now gates BOTH host and image output (they must agree). Git holds no output — `apps/frontend/build` is already gitignored (`/build` in `apps/frontend/.gitignore`), so keeping history clean is automatic, not a new rule.
- SPA-dir readability is part of the ownership invariant decided ONCE: the non-root runtime (`bun`, uid 1000) must read the served SPA, so the COPY carries `--chown=bun:bun` — same decision the `/data` bake made; a root-owned `build/` copied implicitly would be the one silent EACCES hole.
- The in-image SPA build is recorded as ABANDONED, not deprecated: kit's silent worker handshake bug is UNFIXED in kit 3.1.0 (npm `latest`; a control image without the patch reproduces it exactly — log stops at "Analysing routes", no `build/`, exit 0), and even with kit 3.1.0 + the patch the container rebuild diverged host-only-correctly (the patched image shipped `0.ZFZDvDs4.css` where `index.html` referenced `_layout.ZFZDvDs4.css` — the residual name comes from rolldown's css chunking decided during the main vite build, which the fork patch never reaches and which behaves differently under the container's bun bundler than on the host). The host is the one environment that builds the SPA completely AND correctly; that evidence must survive so the in-image approach is not silently reverted.

## Delivery slices

1. **`/api/health` endpoint + persistence ping seam** (the one app slice) — a `ping` member on `Persistence` (pool query stays private to `src/persistence/`), a `health.ts` route registered in `buildApp` BEFORE the bearer gate line, `ServerDeps` gains the ping, `main.ts` composes it from `openPersistence`'s return — verification: offline TDD in `src/server/__tests__/` (reuse the shared fakes pattern): health answers 200 without a token with Postgres up (fake ping resolves), 503 degraded when the fake ping rejects, a suite pins the gate-still-holds (a tokened 401 path unchanged), and the real `Persistence` composition gains an integration-forwarded test of `ping()` over the existing persistence suite pattern.
2. **Deployment artifacts + operator runbook** — `Dockerfile` (multi-stage: builder `bun install --frozen-lockfile` → `prisma generate`; runtime preserving the monorepo layout, prisma CLI present for in-container migration commands (`db:migrate:prod`), plus the prebuilt-SPA COPY with `--chown=bun:bun`), `.dockerignore`, `docker-compose.deploy.yml` (app + pinned postgres:18 with `pg_isready` + pinned chroma tag + ollama; `/data` named volume, `./config` bind mount, `./import-data` mount; healthcheck hitting `/api/health`; env wiring per R-decisions), and a deployment section in the root README — verification: `docker build` succeeds offline-independent (no goodbase check beyond glibc), `docker compose -f docker-compose.deploy.yml config` validates, and a manual smoke: `bun run build:frontend:prod` → build → copy config (uid-aligned) → up → `ollama pull embeddinggemma` → health green → db:migrate:prod (before first boot) → stop app → ops+docs import → start → SPA serves, a `--ask`/UI question lands end-to-end, and `docker compose -f docker-compose.deploy.yml run --rm -T app bun run start -- --force-kpi-gen --cli < /dev/null` exits 0 on its own.
3. **Host frontend build + image handoff** (the reconsideration's resolution) — `docker/build-frontend.sh`: clean-build `apps/frontend` (`rm -rf apps/frontend/build && bun --filter=frontend run build`), gate on `docker/check-immutable-assets.mjs` (exit 0 only if references resolve), surfaced as root `bun run build:frontend:prod`; Dockerfile builder loses the frontend build + patch step, `docker/patch-kit-fork.js` is deleted, `.dockerignore` un-excludes only `apps/frontend/build`, and the runtime gains `COPY --chown=bun:bun apps/frontend/build /app/apps/frontend/build` AFTER the runtime's `COPY --from=build` — verification: script exits 0 on a clean build and 1 with the tripwire naming the missing ref; the tripwire passes against the IMAGE's copied output (host and image agree); `docker build` with `apps/frontend/build` deliberately absent from the context FAILS at the COPY naming the source; no git-tracked output (`apps/frontend/build` already gitignored); grep confirms zero non-historical references to `patch-kit-fork`.

## Verification

- Profile: integration for slice 1 (real routes over fake persistence pieces offline; the ping seam is honest code exercised at its real seam), manual-observable for slice 2 (docker artifacts have no practical substitute for a real build + compose run + live smoke in this repo — no CI exists).
- Evidence: slice 1 = the new suites in `bun --filter=server run test` green alongside the existing gate suite (the registered-before-gate property and unchanged 401s pinned); slice 2 = `docker build` succeeds, compose config validates, and the one-command smoke sequence in the README reproduces the scenarios (health 200/503, SPA same-origin, import then serve); slice 3 = mechanical: `docker/check-immutable-assets.mjs` passes against BOTH the host build and the image's copied `/app/apps/frontend/build` (docker exec) — host and image must agree; manual-observable: a missing `apps/frontend/build` fails `docker build` loudly at the COPY, and the styled-SPA render is the same visual observation as before, now over a host-built artifact.
- Rationale: slice 1's correct seam is the HTTP contract plus the persistence piece seam; fakes match the repo's existing suite posture (streamless-runtime / memory-session-store) and the real Postgres path is covered by the persistence composition. Slice 2's outcome (an image and an operate-able compose) is only faithfully proven by building and running it; the card asks for the smallest real proof, not invented automation.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Postgres reachability probe | `src/persistence/index.ts` (`openPersistence`) | New `Persistence.ping(): Promise<void>` (throws → unhealthy); pool/query stays private to the folder, one more returned piece | the ONE pg pool already composed | persistence composition; route offline |
| Unauthenticated health route | `src/server/routes/health.ts` (new) | `registerHealthRoutes(app, { ping })`; JSON `{status, postgres}`, 200/503 | lift of the one ping seam | `health.test.ts` offline |
| Composition order + wiring | `src/server/app.ts` (`buildApp`), `src/server/serve.ts`, `src/main.ts` | health registered BEFORE the `bearerAuth` gate line; `main.ts` passes `openPersistence`'s ping into deps | persistence + existing deps | gate-still-holds pin + health suites |
| Image assembly | `Dockerfile` (new) | multi-stage: deps+generate → runtime (layout: `/app` root, `WORKDIR /app/apps/server`, prisma CLI present, `EXPOSE 3000`, and the BINDING `RUN mkdir -p /data && chown bun:bun /data` placed BEFORE `USER bun` (RUN executes as the active USER; mkdir / needs root) — named-volume first-init inherits it); the runtime ALSO `COPY --chown=bun:bun apps/frontend/build /app/apps/frontend/build` — the host-built SPA, after the `COPY --from=build`, missing source fails the build loudly. The builder does NOT build the frontend (patch deleted; see the settled design below) | build context minus `.dockerignore` (with the deliberate `apps/frontend/build` carry) | build + smoke |
| Container identity & writable state | `Dockerfile` + `docker-compose.deploy.yml` + README runbook | ownership decided ONCE: named volumes through image-side `mkdir+chown` (RUN before USER); bind mounts (`./config`, `./import-data`) through the documented uid-1000 alignment (+ `user:` escape hatch); regen/imports run `-T` with stdin at `/dev/null` → immediate EOF → exit 0 | compose first-init semantics; runRepl EOF contract | smoke (fresh volume write; regen self-terminates) |
| Host frontend build | `docker/build-frontend.sh` (new, surfaced as root `build:frontend:prod`) | clean-build `apps/frontend` → tripwire `docker/check-immutable-assets.mjs` gate (exit 0 only if every immutable reference resolves) → leaves `apps/frontend/build` populated for the image COPY; git holds no output (`/build` is already in `apps/frontend/.gitignore`) | frontend package toolchain (host only); check script | tripwire pass + missing-build docker-build failure |
| Context hygiene | `.dockerignore` (new) | excludes `.env*`, `node_modules`, `apps/server/data`, `reports/`, `plots/`, `apps/server/config`, `data_example/`, `docs/`, `.git`, `.turbo`, `layer.bak/`, `apps/frontend/.svelte-kit`, other build outputs — and deliberately CARRIES `apps/frontend/build` (its exclusion line removed: prebuilt SPA, no secrets/state) | — | build contains no secrets/data (spot-check `docker build` context listing) |
| Deployment topology | `docker-compose.deploy.yml` (new) | services app/postgres/chroma/ollama; named volume `/data`; bind mounts `./config` (RW) + `./import-data` (RO); app healthcheck; `depends_on` conditions; tagged pins where marked | runtime image; host .env (env_file) | compose config + smoke |
| Operator lifecycle docs | root README deployment section | one place: bootstrap (copy config, set env), up, db:migrate:prod (BEFORE first boot — superseded from db:push, see persistence-prisma-migrations.md), imports, regen flags, single-writer sequencing | compose file | live smoke reproduces the sequence |

### Illustrative shape

```ts
// src/persistence/index.ts — one more piece, pool never escapes
export interface Persistence {
	saver: BaseCheckpointSaver;
	sessions: SessionStore;
	readThreadMessages: (threadId: string) => Promise<ThreadMessage[]>;
	/** SELECT 1 over the shared pool; throws on unreachability — the route maps it. */
	ping: () => Promise<void>;
	close(): Promise<void>;
}

// src/server/routes/health.ts — registered before the gate in buildApp
export interface HealthRouteDeps {
	ping: () => Promise<void>;
}
export function registerHealthRoutes(app: Hono, deps: HealthRouteDeps): void {
	app.get("/api/health", async (c) => {
		try { await deps.ping(); return c.json({ status: "ok", postgres: "ok" }, 200); }
		catch (e) { return c.json({ status: "degraded", postgres: classifyCause(e) }, 503); } // "connection-refused"|"timeout"|"unreachable"|"unknown"; raw message → stderr
	});
}
```

```dockerfile
# Dockerfile — illustrative stages
FROM oven/bun:<pin>-debian AS build      # deps + prisma generate — NO frontend build, NO kit patch
FROM oven/bun:<pin>-debian-slim? AS runtime  # full node_modules kept (prisma CLI lives in devDeps) — pin family only
COPY --from=build /app /app
# Prebuilt SPA: built on the HOST by `bun run build:frontend:prod`
# (docker/build-frontend.sh, tripwire-gated). The build context carries
# apps/frontend/build (its .dockerignore exclusion is removed); a missing
# source FAILS this build loudly — the image never builds the SPA itself.
COPY --chown=bun:bun apps/frontend/build /app/apps/frontend/build
WORKDIR /app/apps/server
EXPOSE 3000
# BINDING, not illustrative: named-volume first-init copies this dir's OWNERSHIP
# into an empty /data volume — the non-root runtime's writes to bi.db, reports,
# plots depend on it (bind mounts get uid alignment from the runbook instead).
# Runs BEFORE `USER bun`: RUN executes as the active USER and mkdir / needs root.
RUN mkdir -p /data && chown bun:bun /data
USER bun
CMD ["bun", "run", "start"]
```

```yaml
# docker-compose.deploy.yml — illustrative service shoulders
services:
  app:      { build: {dockerfile: Dockerfile}, healthcheck: */api/health via bun fetch*/,
            volumes: ["/data:/data" named (ownership from image chown), "./config:/app/apps/server/config" bind RW (host uid aligned, runbook), "./import-data:/import-data" bind RO (uid aligned)],
            environment: DUCKDB_PATH=/data/bi.db, OLLAMA_BASE_URL=http://ollama:11434, env-file: .env-deploy }
  postgres: { image: postgres:18 (pinned, pg_isready healthcheck) }
  chroma:   { image: chromadb/chroma:<PIN — 3.5-client-compatible tag, resolved at implementation> }
  ollama:   { image: ollama/ollama:<pin>, existing conf embeddings section requires a pulled model }
# Runbook named steps (README deployment section). ALWAYS first, in this
# order: `bun run build:frontend:prod` (host builds + gates the SPA the image
# will COPY) → `docker build`/compose build. EVERY command targets THIS
# stack via `-f docker-compose.deploy.yml` — bare compose silently targets the
# DEV stack. copy config (uid-aligned, keep the embeddings section) →
# `docker compose -f docker-compose.deploy.yml up -d` →
# `docker compose -f docker-compose.deploy.yml exec ollama ollama pull
# embeddinggemma` → health green →
# `docker compose -f docker-compose.deploy.yml run --rm app bun --filter=server
# run db:migrate:prod BEFORE first boot` → stop app → imports (-T, stdin at /dev/null) → start app.
# Regeneration: stop app → `docker compose -f docker-compose.deploy.yml run
# --rm -T app bun run start -- --force-kpi-gen --cli < /dev/null` with the FULL
# conf-role key set present (tracked conf: OPENCODE_API_KEY + GOOGLE_API_KEY —
# main.ts builds all three role models before the entry branch) — REPL reads
# EOF immediately → exit 0, --rm cleans; model name `embeddinggemma`, NOT
# embeddinggemma-2. Imports/config mounting fail EACCES on uid mismatch —
# alignment (or `user:`) is the documented prerequisite, not an optional tip.
```

```conf
# operator conf (host copy of apps/server/config/kpis/conf.yaml)
reports: { path: /data/reports }
plots:   { path: /data/plots }
```

### Design constraints

- Coordination hidden from callers: the pool/query for the probe never escapes `src/persistence/` — routes see a throw-mapping function; the monorepo-layout trick (WORKDIR) and the prisma-CLI-presence trick are hidden inside the Dockerfile, callers just run the documented commands.
- Responsibilities deliberately separated: health (app code, TDD-able) vs image assembly vs compose topology vs operator docs — each changes for different reasons; the persistence ping is the ONLY seam crossed.
- Public surface justified by: `Persistence.ping` is the minimal honest extension (Postgres is the only boot-contacted, long-lived state dependency; Chroma/DuckDB are lazy and excluded by decision R7); `registerHealthRoutes` follows the repo's register-function-per-route-group pattern; `ServerDeps` gains one member.
- Existing capabilities evaluated: write-time `mkdir -p` already exists in BOTH write tools (report-tools.ts:176, plot-tools.ts:318) → no mkdir code, `/data/reports`+`/data/plots` self-create on first write; conf `reports.path`/`plots.path` and `DUCKDB_PATH` env already redirect state to `/data` with zero code; named-volume first-init is a DOCKER capability (empty named volume inherits image-dir content+ownership) rather than an entrypoint script; the REPL's verified EOF contract (`runRepl` returns 0 on EOF, reader closed after) is a runtime capability reused as the lifecycle one-shot's termination; `static.ts` already serves same-origin; the shared fakes pattern covers offline route tests; the dev compose's postgres:18+healthcheck pattern is reused, not reinvented.
- Registration-order honesty: the health route must not rely on the wildcard's `/api` decline; it is a concrete route ahead of the gate, and the suite pins that the gate still answers 401 on every other `/api` path.

### Alternatives considered

- Entrypoint-orchestrated lifecycle (wrap db push/imports/regen in container logic): REJECTED — user chose explicit commands (R1); an orchestrating entrypoint would also blur the plain server-start entry and the single-writer stop/import/start sequencing.
- Extend the dev `docker-compose.yml`: REJECTED — dev file is infra-only and must stay untouched (R2); deploy's pinned services, volumes, and healthcheck are a different lifecycle.
- Alpine base: REJECTED — chromadb@3.5 native bindings have no musl variants; onnxruntime-node/sharp are glibc-prebuilt; glibc debian family is the only faithful base.
- Health on `/` vs `/api/health`: REJECTED — `/` is the SPA shell in a healthy deployment (the static group's contract); `/api/health` keeps machine-checks off the content surface and needs no shell-vs-diagnostic fork. Also considered piggybacking on the static wildcard's `/api` decline — rejected: it would make health depend on fallback honesty and the missing-build remedy state.
- Pruning devDependencies in the runtime image: REJECTED — `db:push` MUST run inside the runtime container (R1) and the prisma CLI is a devDependency; pruning either fragiles copy-out of prisma internals or requires a second install path. Full node_modules is the clean resolution; image-size economy is not the driver for this deployment.
- One-time entrypoint mkdir for `/data/reports`, `/data/plots`: UNNECESSARY — verified both write tools `mkdir -p` at write time; no operator bootstrap and no helper app code.
- Non-root write problem, option (b) — drop non-root (run as root): REJECTED — solves nothing bind-mount-wise (uid alignment is needed there regardless) and enlarges the attack surface for zero named-volume benefit; image-side `mkdir+chown` covers the named-volume case with one line the first-init copies.
- Non-root write problem, option (c) — operator `chown`/`--user` on every state path: REJECTED as the PRIMARY — it is a per-deploy manual step for the most common path; kept ONLY for the bind-mount case (`./config`, `./import-data`), where ownership is genuinely host-side and cannot be baked; `user:` override stays the documented escape hatch.
- Making the `ollama pull` step optional: N/A as a design — the conf keeps the embeddings section (dropping it re-stamps the `company-context` collection into two-models hazard with the current corpus), so the pull precedes the first EF build, in the runbook AND the smoke, by construction.
- Regen completion via documented interrupt (option (a): bare server-mode `--force-kpi-gen`, watch stderr for the listen line, then Ctrl-C → graceful exit): REJECTED — the process never terminates on its own (entryMode routes no-flag argv to SERVER mode), an operator must babysit and signal it, and between regen-success and the signal it holds the Postgres pool and the /data DuckDB file; the REPL-EOF form (--force-kpi-gen + --cli, `-T`, stdin at `/dev/null`) exits 0 by itself (verified: `runRepl` returns 0 on EOF and closes the reader), which also makes CI-able repeats trivial.
- Kit postbuild bun-worker failure, option (a) — build the frontend on the HOST and COPY `apps/frontend/build` into the image: REJECTED at the time (contradicted the then-current builder form and re-coupled the image's SPA to host build state) — OVERTURNED by the 2026-09-27 reconsideration: it is now THE settled design, because the in-image path cannot be made both complete and correct (see the settled section below). The host's build output is deterministic here (kit 3.1.0, tripwire-gated), so the coupling is benign and the ordering contract makes staleness loud.
- Option (b) — a Node-based frontend stage inside the same image: REJECTED — fights bun's isolated `node_modules/.bun` layout (the workspace was installed by bun; running a second install path under Node for the frontend stage is untested and doubles the install surface for no measured benefit).
- Option (c) — kit's documented in-process postbuild switch: REJECTED as unavailable — no such option exists in kit@3.0.1; the in-process behavior had to be supplied by the patch.
- Option (d) — /dev/shm tuning so kit's worker handshake succeeds inside oven/bun: REJECTED — shm size is not under our control for the failing stage under BuildKit; the divergence is not a resource limit but the missed result/exit handshake, so tuning cannot fix it. FORMER DECISION: the in-process patch (`docker/patch-kit-fork.js`) — CHECKED IN AND SINCE REMOVED: the patch repaired the forked() call sites (analyse/prerender/fallback — the fallback writes index.html, so the SPA WAS produced in-process), but the residual `_layout` css name comes from rolldown's css chunking decided during the MAIN vite build, which the patch never reaches and which behaves differently under the container's bun bundler than on the host; a kit upgrade is therefore no longer an image-build tripwire concern — the image no longer touches kit's build internals at all.


## Evidence (verified this session — host-build + COPY design)

All slice-3 contracts were executed against the real toolchain, not asserted:

- `bun run build:frontend:prod` exits 0 on a clean build, gated by the tripwire (17/17 references resolve).
- Image rebuild succeeds with NO in-image frontend build and NO kit patch; the build log shows `COPY --chown=bun:bun apps/frontend/build /app/apps/frontend/build`.
- Tripwire run INSIDE the image passes **17/17** — the exact check that failed before this design (`_layout.<hash>.css` dangling reference is gone; the image now serves the host-verified SPA verbatim).
- Ownership invariant: the non-root runtime (uid 1000 `bun`) can READ the copied SPA (same uid-1000 contract as `/data`).
- Loud-failure contract: building with `apps/frontend/build` absent from the context FAILS the image build at the COPY naming the source — a silent unstyled/absent SPA is not constructible.
- `docker/patch-kit-fork.js` DELETED; zero non-historical references remain.
- `apps/frontend/build` is untracked by git (already gitignored) — build output never enters history.
- No regression: `bun --filter=server run test` 410 pass / 0 fail; `bun run check-types` 4/4 green; `docker compose -f docker-compose.deploy.yml config` valid.

## Settled design (2026-09-27 reconsideration, resolved by user decision)

The `frontend-css-asset-mismatch` card fixed the unstyled-SPA bug by bumping
`@sveltejs/kit` **3.0.1 → 3.1.0** (zero source changes; kit ≤3.0.1 referenced
`_layout.<hash>.css`, a file the bundler never emits). The reconsideration's
evidence — **all verified this session, recorded so the decision is not
silently reverted**:

- **Host build (kit 3.1.0, worker postbuild): CONSISTENT.**
  `node docker/check-immutable-assets.mjs` → OK, 17/17 refs resolve; the
  tripwire is genuine — it FAILS on a synthetic `_layout` build.
- **In-image silent build: UNFIXED.** A control image built with the patch step
  REMOVED reproduces the original silent no-SPA exactly (log stops at
  "Analysing routes", no `build/`, exit 0). Kit 3.1.0 still does not fix the
  worker handshake inside oven/bun — so in-image building required the patch
  permanently.
- **In-image patched build: DIVERGED (container-only).** Even with kit 3.1.0 +
  the patch, the patched image's tripwire FAILED — `index.html` referenced
  `_layout.ZFZDvDs4.css` while only `0.ZFZDvDs4.css` shipped. `build/` is
  `.dockerignore`d so this was a genuine in-container rebuild, not a stale COPY.
  Root cause: the patch is a faithful swap only at `forked()` call sites
  (analyse/prerender/fallback — the fallback writes index.html, so the SPA WAS
  produced in-process); the residual `_layout` name comes from rolldown's css
  chunking decided during the MAIN vite build, which the patch never reaches and
  which behaves differently under the container's bun bundler than on the host.

**DECIDED — build the frontend on the HOST, carry it in (do not relitigate):**
No environment that builds the SPA in the image can be trusted; the host is the
one environment that builds it both completely (worker handshake intact) and
correctly (css naming agrees). Therefore the SPA is built on the HOST by
`docker/build-frontend.sh` (surfaced as root `bun run build:frontend:prod`:
clean-build → tripwire gate → exit 0), and the image COPYs the prebuilt
`apps/frontend/build` (`COPY --chown=bun:bun … `) instead of building it.
Consequences (full detail in the Constraints and Delivery slices above):

1. `docker/patch-kit-fork.js` is **DELETED** — dead once nothing builds the SPA
   in-image (confirmed: no remaining references outside historical story-prose
   and the AGENTS.md Docker section, which must be reworded).
2. The builder stage no longer builds the frontend and no longer patches kit;
   the runtime stage gains the COPY with `--chown=bun:bun`, placed after the
   `COPY --from=build` line.
3. `.dockerignore` drops ONLY the `apps/frontend/build` exclusion (one chosen
   mechanism: the build context carries it deliberately — no staging path, no
   negation tricks); `apps/frontend/.svelte-kit` stays excluded; no secrets or
   operator state ride along.
4. Ordering contract: the runbook's first step is `bun run build:frontend:prod`;
   a missing `apps/frontend/build` fails the `docker build` LOUDLY at the COPY
   naming the source — never a silently missing or unstyled SPA.
5. No git-tracked output: `apps/frontend/build` is already gitignored
   (`/build` in `apps/frontend/.gitignore`), so clean history is automatic.
6. The tripwire remains the durable mechanical gate and now runs against BOTH
   the host build and the image's copied output (host and image must agree).

Failure to serve an exact `embeddinggemma` pull, uid-mismatched bind mounts,
single-writer import ordering, and the `/data` ownership bake are untouched by
this decision.

