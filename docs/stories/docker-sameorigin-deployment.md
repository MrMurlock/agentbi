# Docker deployment: same-origin server + frontend image with operator lifecycle commands

- Status: Done (the migrations provisioning moved from `db push` to Prisma migrations — see docs/stories/persistence-prisma-migrations.md): the SPA build moves BACK
  IN-IMAGE on a pinned bun 1.4.x debian base (the 1.3.10-specific worker
  bug was the real cause of the historical failures; the kit-fork patch was
  never the fix). Reopened slice 4 is IMPLEMENTED + reviewed + LIVE-SMOKED (boot path, 2026-10-19): the deploy compose booted from the freshly-built 1.4.3 image and served correctly. Done.

## Outcome

A production Docker image packages the AgentBI server (run from source, WORKDIR
`apps/server`) together with the built frontend SPA — built IN-IMAGE by the
builder stage on a pinned bun 1.4.x debian base and gated by the
reference-resolve tripwire inside the build (the historical 1.3.10 in-image
failures were a base-bun bug, not a kit/container property — see the REVERSED
settled design at the bottom); the server serves the SPA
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

- Given the builder stage runs `bun run build` (turbo) on the pinned bun 1.4.x debian base, when the SPA build completes, then a `RUN node docker/check-immutable-assets.mjs apps/frontend/build` step in the SAME builder gates it: the docker build fails LOUDLY naming the dangling reference(s) if any `/_app/immutable/**` reference in `index.html` does not resolve — the tripwire now validates the exact artifact the image will serve, strictly stronger than the former host-side gate.
- Given a base image BELOW bun 1.4.x (e.g. 1.3.10), when the in-image SPA build runs, then it silently no-builds (the 1.3.10-only worker_threads postbuild handshake bug) and the tripwire step FAILS the build with `FAIL: no index.html at …` — a downgrade below 1.4.x cannot ship a silently absent SPA; the historical control (verified 2026-09-27) is the evidence this would resume.
- Given the pinned base tag does not exist (a wrong `oven/bun:<x>-debian` reference), when `docker build` runs, then it fails at `FROM` naming the unresolvable tag — the developer MUST verify the exact pin exists before adopting it (see Constraints).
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

- glibc base only: chromadb@3.5 native bindings have no musl variants (onnxruntime-node/sharp prebuilds) → NO alpine; `oven/bun` **debian** variants, pinned to an exact **1.4.x debian tag on BOTH stages** (target `oven/bun:1.4.3-debian` — the developer MUST verify this exact tag exists at implementation time and fall back to whatever fixed 1.4.x debian tag carries bun 1.4.3, recording the verified tag as the pin; `oven/bun:latest` IS the debian variant but the moving `latest` tag is avoided per repo discipline; `latest-debian` does NOT exist).
- `staticBuild` resolves `<cwd>/../frontend/build`, NOT env-overridable → WORKDIR must be `apps/server` and the image must preserve the monorepo layout (`/app` = repo root).
- Build context contains live secrets and live state (root + apps/server `.env`, `apps/server/data/bi.db`+WAL, `reports/`, `plots/`, `node_modules`, `.turbo`, `apps/server/config/`) → a MANDATORY `.dockerignore`; the config layer is NEVER baked (R5).
- Docker single-writer rules carried into the docs: stop-app → import/regen → start (DuckDB single-writer; Chroma lazy first-call, contacted by both imports and generation but not by plain boot; Postgres IS contacted at boot — `startServer`'s container must depend on a healthy postgres).
- Sticky generation failure (`generated.log`, empty-layer hard boot failure) is a deployment-state fact; the recovery commands are the flags per R6, documented in the operator sequence, not code.
- Skills root is baked read-only (`cwd/src/agents/skills`, no override) — the image must carry it; no skill volumes.
- The SPA is built IN-IMAGE again (user decision, 2026-10-19 — the host-build+COPY design is REVERSED): the builder stage runs `RUN bun run build` (turbo, after install + `db:generate`) with the turbo-cache skim kept, and `docker/check-immutable-assets.mjs` becomes an IN-IMAGE BUILD GATE — `RUN node docker/check-immutable-assets.mjs apps/frontend/build` fails the docker build loudly on a dangling reference. `docker/build-frontend.sh` and the root `build:frontend:prod` script are DELETED — no host-build prerequisite exists anymore. NO kit-fork patch (`docker/patch-kit-fork.js` stays deleted) and no kit-internal touching of any kind.
- Context hygiene reverts to build-fresh: `.dockerignore` re-excludes `apps/frontend/build` (the line it deliberately carried before) — the image must BUILD the SPA fresh, never swallow a stale host copy; `apps/frontend/.svelte-kit` stays excluded.
- SPA readability holds by construction, not by `--chown`: the SPA arrives via `COPY --from=build /app /app` (root-owned, default world-readable modes) — the non-root `bun` runtime reads it like every other `/app` file; experiment B verified the tripwire (17/17) inside the final image over that tree; the served-SPA check belongs to the reopened slice's verification.
- Prisma: generate is offline (WASM, devDependency, no DATABASE_URL); the Postgres schema is provisioned by Prisma MIGRATIONS (`migrate deploy`, run BEFORE first boot — `db push` retired, see persistence-prisma-migrations.md); `Session` does NOT self-create → `migrate deploy` required; `saver.setup()` is idempotent against a migrated database and self-creates the checkpointer bookkeeping.
- **The 1.3.10 worker-bug history is a standing constraint**: on a 1.3.10 base the in-image kit build silently fails BOTH ways (worker handshake no-build at "Analysing routes", exit 0; and the `_layout` css-chunk name). A base downgrade below 1.4.x silently re-encounters the no-build — the in-image tripwire gate is the standing defense (no index.html → loud FAIL). This note must survive so the pin is never quietly downgraded again.
- `/api/*` is bearer-gated by one `app.use("/api/*", bearerAuth(...))` line in `buildApp`; static assets are NOT gated (test-pinned). The health route must register BEFORE that gate line and MUST NOT become the SPA-shell wildcard's job.
- User decision: `/api/health` is the ONLY approved application code change. Any further app-side change needs explicit approval (none is needed — see the mkdir finding below). The user-approved health HARDENING is likewise recorded: the 503 body carries a coarse cause class (`connection-refused`/`timeout`/`unreachable`/`unknown`) — the raw pg message goes to stderr only — and the shared pool gains a 5s connect timeout (`PG_CONNECT_TIMEOUT_MS` in `src/persistence/index.ts`, bounding connect-establishment only, never query duration).
- Container runs non-root (`bun`, uid 1000, oven/bun's stock user); writable state is OWNED, not hoped for: `/data` is pre-created and pre-owned in the image so a FRESH named volume inherits that ownership via Docker's first-init copy (bind mounts are NOT covered — uid alignment on `./config` and `./import-data` is an operator prerequisite, `user:` override the escape hatch).
- The tracked conf's embeddings section is CONTRACT: `embeddings: {provider: ollama, model: embeddinggemma}` — the compose ollama must have that model pulled BEFORE the docs import or the first context search; the pull is a named runbook step, not an operator's guess.
- Lifecycle commands that self-terminate are the only documented one-shots: the REPL-EOF argv form (`-- … --force-kpi-gen --cli` with `-T` AND `< /dev/null` — compose `-T` alone does NOT close stdin, so the /dev/null redirect is what feeds the reader an immediate EOF → exit 0, verified `runRepl` EOF contract) — the bare server-mode form never terminates and is not documented anywhere.

## Delivery slices

1. **`/api/health` endpoint + persistence ping seam** (the one app slice) — a `ping` member on `Persistence` (pool query stays private to `src/persistence/`), a `health.ts` route registered in `buildApp` BEFORE the bearer gate line, `ServerDeps` gains the ping, `main.ts` composes it from `openPersistence`'s return — verification: offline TDD in `src/server/__tests__/` (reuse the shared fakes pattern): health answers 200 without a token with Postgres up (fake ping resolves), 503 degraded when the fake ping rejects, a suite pins the gate-still-holds (a tokened 401 path unchanged), and the real `Persistence` composition gains an integration-forwarded test of `ping()` over the existing persistence suite pattern.
2. **Deployment artifacts + operator runbook** — `Dockerfile` (multi-stage: builder `bun install --frozen-lockfile` → `prisma generate`; runtime preserving the monorepo layout, prisma CLI present for in-container migration commands (`db:migrate:prod`), the Dockerfile in its SLICE-4 FORM (in-image SPA build + `RUN node docker/check-immutable-assets.mjs apps/frontend/build` tripwire gate — the former `prebuilt-SPA COPY with --chown=bun:bun` line is GONE, see slice 4), `.dockerignore`, `docker-compose.deploy.yml` (app + pinned postgres:18 with `pg_isready` + pinned chroma tag + ollama; `/data` named volume, `./config` bind mount, `./import-data` mount; healthcheck hitting `/api/health`; env wiring per R-decisions), and a deployment section in the root README — verification: `docker build` succeeds offline-independent (no goodbase check beyond glibc), `docker compose -f docker-compose.deploy.yml config` validates, and a manual smoke: build → copy config (uid-aligned) → up → `ollama pull embeddinggemma` → health green → db:migrate:prod (before first boot) → stop app → ops+docs import → start → SPA serves, a `--ask`/UI question lands end-to-end, and `docker compose -f docker-compose.deploy.yml run --rm -T app bun run start -- --force-kpi-gen --cli < /dev/null` exits 0 on its own. (Slice 2's historical form included the since-deleted `build:frontend:prod` first step — removed by the reopened slice.)
4. **REOPENED (user decision, 2026-10-19): in-image SPA build on a pinned bun 1.4.x debian base** — the overturned slice 3's replacement. Concretely:
   - BOTH Dockerfile stages `FROM` the verified exact 1.4.x debian tag (target `oven/bun:1.4.3-debian`; the developer MUST verify the tag exists at implementation — e.g. `docker manifest inspect oven/bun:1.4.3-debian` — and fall back to whatever fixed 1.4.x debian tag carries bun 1.4.3, recording the verified tag as the pin and in the Dockerfile comment). The runtime base moves off 1.3.10 with it.
   - Builder restores the in-image frontend build: `RUN bun run build` (turbo) after install + `db:generate`; turbo-cache skim kept; NO kit-fork patch (stays deleted).
   - The runtime's prebuilt-SPA `COPY --chown=bun:bun apps/frontend/build …` is REMOVED — the SPA flows through `COPY --from=build /app /app` as before.
   - The tripwire moves its role to an IN-IMAGE BUILD GATE: `RUN node docker/check-immutable-assets.mjs apps/frontend/build` in the builder after the build step.
   - DELETE `docker/build-frontend.sh` and the root `build:frontend:prod` script (root `package.json:25`).
   - `.dockerignore` re-excludes `apps/frontend/build`.
   - Runbook/AGENTS/docs corrections: (a) remove the `bun run build:frontend:prod` first step AND its accompanying comment+command block from the README deploy flow (README.md:90-92 — the whole block goes with the deleted host script); (b) correct README.md:50's "with `apps/frontend/build` copied in" to in-image wording (the image builds the SPA fresh — nothing is copied host-side — `.dockerignore` re-excludes `build/`); (c) reword the AGENTS.md Docker section (AGENTS.md:161 area) — in-image build, deleted host script, base off 1.3.10, also reword kit's in-image paragraph; (d) reword the `frontend-css-asset-mismatch.md` Status note (its lines ~3-8 call the host-build+COPY design "settled" and the in-image build "abandoned" — point it at the reopened in-image design on the pinned 1.4.x base with the tripwire as the in-image gate) and mark its line-79 "satisfied via the deployment card's host-build+COPY design" as HISTORICAL (superseded — the tripwire gate is now an in-image build gate).
   - Verification: `docker build` succeeds with the build+tripwire steps in the log; tripwire green inside the builder (17/17); final image contains `apps/frontend/build/index.html` with the tripwire again 17/17; `/data` bun:bun ownership bake intact; prisma CLI + generated client present; `db:migrate:prod` resolves in-container; SPA serves styled (visual); image size recorded vs the previous `agentbi:deploy` (experiment measured −6.17 MB). NEGATIVE evidence is stated as the HISTORICAL control, not re-proven by a downgrade build: the 1.3.10-era control image (log stopped at "Analysing routes", no `build/`) is the recorded proof the gate catches a downgrade — no mandatory downgrade-build in this slice.

## Verification

- Profile: integration for slice 1 (real routes over fake persistence pieces offline; the ping seam is honest code exercised at its real seam), manual-observable for slice 2 AND the reopened slice 4 (docker artifacts have no practical substitute for a real build + compose run + live smoke in this repo — no CI exists).
- Evidence: slice 1 = the new suites in `bun --filter=server run test` green alongside the existing gate suite (the registered-before-gate property and unchanged 401s pinned); slice 2 = `docker build` succeeds, compose config validates, and the one-command smoke sequence in the README reproduces the scenarios (health 200/503, SPA same-origin, import then serve); slice 4 = `docker build` succeeds with the in-image build + tripwire steps in the log; the builder's tripwire run is green (17/17); the final image contains `apps/frontend/build/index.html` and an in-image tripwire re-check passes 17/17 (verified in experiment B); `/data` bun:bun ownership, prisma CLI and generated client, and in-container `db:migrate:prod` all re-verified in experiment B; the styled-SPA render is the same visual observation over an in-image-built artifact; the negative evidence is the HISTORICAL 1.3.10 control (silent no-build reproduced, recorded in this card) — not a mandated downgrade build.
- Rationale: slice 1's correct seam is the HTTP contract plus the persistence piece seam; fakes match the repo's existing suite posture (streamless-runtime / memory-session-store) and the real Postgres path is covered by the persistence composition. Slice 2's outcome (an image and an operate-able compose) is only faithfully proven by building and running it; the card asks for the smallest real proof, not invented automation.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Postgres reachability probe | `src/persistence/index.ts` (`openPersistence`) | New `Persistence.ping(): Promise<void>` (throws → unhealthy); pool/query stays private to the folder, one more returned piece | the ONE pg pool already composed | persistence composition; route offline |
| Unauthenticated health route | `src/server/routes/health.ts` (new) | `registerHealthRoutes(app, { ping })`; JSON `{status, postgres}`, 200/503 | lift of the one ping seam | `health.test.ts` offline |
| Composition order + wiring | `src/server/app.ts` (`buildApp`), `src/server/serve.ts`, `src/main.ts` | health registered BEFORE the `bearerAuth` gate line; `main.ts` passes `openPersistence`'s ping into deps | persistence + existing deps | gate-still-holds pin + health suites |
| Image assembly | `Dockerfile` | multi-stage: deps+generate+IN-IMAGE `bun run build` + tripwire gate `RUN node docker/check-immutable-assets.mjs apps/frontend/build` → runtime (layout: `/app` root, `WORKDIR /app/apps/server`, prisma CLI present, `EXPOSE 3000`, and the BINDING `RUN mkdir -p /data && chown bun:bun /data` placed BEFORE `USER bun` (RUN executes as the active USER; mkdir / needs root) — named-volume first-init inherits it). SPA flows through `COPY --from=build /app /app` — NO prebuilt-SPA COPY line. Both stages FROM the pinned 1.4.x debian base | build context minus `.dockerignore` (build/ excluded fresh) | build + smoke (slice 4) |
| Container identity & writable state | `Dockerfile` + `docker-compose.deploy.yml` + README runbook | ownership decided ONCE: named volumes through image-side `mkdir+chown` (RUN before USER); bind mounts (`./config`, `./import-data`) through the documented uid-1000 alignment (+ `user:` escape hatch); regen/imports run `-T` with stdin at `/dev/null` → immediate EOF → exit 0 | compose first-init semantics; runRepl EOF contract | smoke (fresh volume write; regen self-terminates) |
| Context hygiene | `.dockerignore` | excludes `.env*`, `node_modules`, `apps/server/data`, `reports/`, `plots/`, `apps/server/config`, `data_example/`, `docs/`, `.git`, `.turbo`, `layer.bak/`, `apps/frontend/.svelte-kit`, other build outputs — and EXCLUDES `apps/frontend/build` again (the image builds the SPA fresh; no stale host copy may ride the context) | — | build contains no secrets/data (spot-check `docker build` context listing) |
| Deployment topology | `docker-compose.deploy.yml` (new) | services app/postgres/chroma/ollama; named volume `/data`; bind mounts `./config` (RW) + `./import-data` (RO); app healthcheck; `depends_on` conditions; tagged pins where marked | runtime image; host .env (env_file) | compose config + smoke |
| Operator lifecycle docs | root README deployment section | one place: bootstrap (copy config, set env), BUILD, up, db:migrate:prod (BEFORE first boot), imports, regen flags, single-writer sequencing — the former `bun run build:frontend:prod` FIRST STEP is REMOVED by slice 4 | compose file | live smoke reproduces the sequence |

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
# Pin: NOT 1.3.10. The 1.3.10 base silently breaks the in-image kit build
# (worker handshake no-build + wrong css-chunk name) — both fixed by bun 1.4.x.
# Optional -slim: no; full node_modules kept (prisma CLI lives in devDeps).
FROM oven/bun:<verified 1.4.x debian pin, both stages> AS build
WORKDIR /app
COPY . /app
RUN bun install --frozen-lockfile
RUN bun run db:generate
# In-image SPA build (RESTORED — REVERSED former host-build decision): a bun
# 1.4.x base builds it completely and correctly; on ≤1.3.x the tripwire below
# FAILS the build loudly (the historical silent no-build cannot ship).
RUN bun run build
# Turbo-cache skim after the build.
RUN rm -rf /app/.turbo /app/apps/*/.turbo /app/packages/*/.turbo
# GATE: the artifact this image will serve is validated INSIDE the build.
RUN node docker/check-immutable-assets.mjs apps/frontend/build

FROM oven/bun:<same pin> AS runtime
WORKDIR /app
# full node_modules carried (prisma CLI = devDependency → db:migrate:prod in-container).
COPY --from=build /app /app
# NO prebuilt-SPA COPY: the SPA came in via --from=build.

# ── BINDING (verified): mkdir / needs root. RUN executes as the active USER,
# so this ownership must happen BEFORE `USER bun` so named-volume first-init
# inherits the (bun:bun, uid 1000) ownership into an empty /data volume.
RUN mkdir -p /data && chown bun:bun /data

WORKDIR /app/apps/server
EXPOSE 3000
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
# Runbook named steps (README deployment section). Build & up: `docker build`
# (the image builds + tripwire-gates the SPA itself — NO host build step any
# more; `build:frontend:prod` is deleted). EVERY command targets THIS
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
- Kit postbuild bun-worker failure, option (a) — build the frontend on the HOST and COPY `apps/frontend/build` into the image: **FORMER DECISION, REVERSED (2026-10-19)**. Adopted by the 2026-09-27 reconsideration on the then-correct evidence that the in-image path could not be made complete and correct; experimentally OVERTURNED this session: the failures were oven/bun **1.3.10-specific**, not kit/container properties. On bun 1.4.3 (`oven/bun:latest`, debian trixie/glibc verified) an UNPATCHED in-image build completes correctly (tripwire 17/17 inside the final image, prisma CLI/client present, /data ownership intact, db:migrate:prod resolves). The kit-fork patch was never the real fix; the base bun version was. The host-build machinery (`docker/build-frontend.sh`, `build:frontend:prod`, the context-carry COPY) is deleted/un-excluded accordingly. Historical 1.3.10 evidence is preserved in the Constraints as a downgrade tripwire.
- Option (b) — a Node-based frontend stage inside the same image: REJECTED — fights bun's isolated `node_modules/.bun` layout (the workspace was installed by bun; running a second install path under Node for the frontend stage is untested and doubles the install surface for no measured benefit).
- Base tag `oven/bun:latest` (the tag the experiment actually used): ADOPTED AS TARGET BUT NOT THE PIN — the tested `latest` moves; per repo discipline the implementation pins the EXACT 1.4.x debian tag (`oven/bun:1.4.3-debian` as the target), verified to exist at implementation (`docker manifest inspect`) and falling back to whatever fixed 1.4.x debian tag carries bun 1.4.3; the verified tag is recorded as the pin. `oven/bun:latest-debian` does NOT exist; `latest` IS the debian variant — do not "fix" the pin by appending `-debian` to `latest`.
- Option (c) — kit's documented in-process postbuild switch: REJECTED as unavailable — no such option exists in kit@3.0.1; the in-process behavior had to be supplied by the patch.
- Option (d) — /dev/shm tuning so kit's worker handshake succeeds inside oven/bun: REJECTED — shm size is not under our control for the failing stage under BuildKit; the divergence is not a resource limit but the missed result/exit handshake, so tuning cannot fix it. FORMER DECISION: the in-process patch (`docker/patch-kit-fork.js`) — CHECKED IN AND SINCE REMOVED: the patch repaired the forked() call sites (analyse/prerender/fallback — the fallback writes index.html, so the SPA WAS produced in-process), but the residual `_layout` css name comes from rolldown's css chunking decided during the MAIN vite build, which the patch never reaches and which behaves differently under the container's bun bundler than on the host; a kit upgrade is therefore no longer an image-build tripwire concern — the image no longer touches kit's build internals at all.


### Live smoke evidence (2026-10-19, boot path, no LLM spend)

The deploy compose (`docker-compose.deploy.yml`) booted from the freshly-built
`oven/bun:1.4.3-debian` image (`agentbi-deploy-app`, built via `compose build app`
— exercises the in-image SPA build end-to-end). Ollama was skipped: the card's
evidence holds that a plain boot contacts ONLY Postgres (Chroma/DuckDB are lazy
on the first tool call), and this smoke deliberately covers boot/serve/schema,
not the RAG query path.

| Step | Result |
|---|---|
| `up -d --build postgres chroma` | postgres healthy in ~30s (pg_isready) |
| `run --rm app bun --filter=server run db:migrate:prod` (BEFORE first boot) | **P3005 "schema not empty"** — the deploy postgres's reused named volume already held the 5 tables from a prior run with no `_prisma_migrations` (created by the old `db:push` path). This is the card's condition-based recovery case, hit for real. |
| `run --rm app ./node_modules/.bin/prisma migrate resolve --applied 20261019030658_init_migration` | "Migration … marked as applied." NOTE: the container's WORKDIR is already `/app/apps/server`, so the runbook must NOT prefix `cd apps/server` for in-container prisma commands. |
| `migrate deploy` again | **"No pending migrations to apply." exit 0** — baseline path sound |
| `up -d app` | healthy in ~15s; log: "Serving 27 KPI(s) across 6 domain(s); generation skipped" + "AgentBI API serving on http://localhost:3000/api — bearer-auth gated" |
| `GET /api/health` (no token) | **200** `{"status":"ok","postgres":"ok"}` |
| `GET /` (no token) | **200** `text/html` len=1932, HTML shell |
| SPA shell's css reference | `/_app/immutable/assets/0.ZFZDvDs4.css` → **200** `text/css` — the CORRECT asset name (not the historical `_layout.*` dangling ref) and it loads: the SPA is styled |
| `GET /api/sessions` no token / with token | **401** (gate holds) / **400** (authed — route validation, not auth) |

The styled-SPA row is the decisive proof: it is the exact defect that motivated
the whole deployment arc, now verified served-styled from an in-image-built
artifact on the 1.4.3 base.

## Evidence (2026-09-27 — host-build + COPY design; the slice-3 contracts below are SUPERSEDED by slice 4's experiment, EXCEPT the historical 1.3.10 controls, which are still load-bearing as the downgrade tripwire's evidence)

All slice-3 contracts were executed against the real toolchain, not asserted:

- `bun run build:frontend:prod` exits 0 on a clean build, gated by the tripwire (17/17 references resolve).
- Image rebuild succeeds with NO in-image frontend build and NO kit patch; the build log shows `COPY --chown=bun:bun apps/frontend/build /app/apps/frontend/build`.
- Tripwire run INSIDE the image passes **17/17** — the exact check that failed before this design (`_layout.<hash>.css` dangling reference is gone; the image now serves the host-verified SPA verbatim).
- Ownership invariant: the non-root runtime (uid 1000 `bun`) can READ the copied SPA (same uid-1000 contract as `/data`).
- Loud-failure contract: building with `apps/frontend/build` absent from the context FAILS the image build at the COPY naming the source — a silent unstyled/absent SPA is not constructible.
- `docker/patch-kit-fork.js` DELETED; zero non-historical references remain.
- `apps/frontend/build` is untracked by git (already gitignored) — build output never enters history.
- No regression: `bun --filter=server run test` 410 pass / 0 fail; `bun run check-types` 4/4 green; `docker compose -f docker-compose.deploy.yml config` valid.

## Evidence (2026-10-19 reopened-slice experiment — verified this session, basis of the user decision)

- **The bun-1.3.10-specificity hypothesis was TESTED and CONFIRMED.** With `oven/bun:latest` (bun **1.4.3**, verified debian trixie/glibc, NOT alpine):
- **(A) minimal frontend build**: build COMPLETES ("Wrote site to build"), tripwire 17/17.
- **(B) full image with the in-image SPA build restored** (turbo build, no patch): build completes, tripwire 17/17 inside the final image, prisma CLI + generated client present, `/data` bun:bun ownership intact, `bun run db:migrate:prod` resolves.
- **BOTH historical failure modes are gone on 1.4.x**: the worker_threads postbuild handshake (silent no-build at "Analysing routes") AND the wrong css-chunk name (`_layout.<hash>.css` vs `0.<hash>.css`). The kit-fork patch was never the real fix; the base bun version was.
- **Size (the user's drop-condition)**: full-latest image = 1,767,035,684 B vs committed agentbi:deploy = 1,773,201,625 B → **−6.17 MB** (latest base ~10 MB smaller; in-image artifacts nearly offset). Size-neutral-to-positive — recorded as the slice-4 size baseline to compare against (the committed agentbi:deploy is the reference).
- **Tag fact**: `oven/bun:latest-debian` does NOT exist; the tested tag was `oven/bun:latest`, which IS the debian variant. The implementation pins an exact 1.4.x debian tag instead.

## Settled design (2026-09-27 reconsideration) — **REVERSED by user decision, 2026-10-19** (kept for the historical evidence; do not re-adopt without the 1.3.10-history constraint above)

The host-build decision below was REVERSED: its two blocking failures were
bun-1.3.10-specific and are gone on 1.4.x (see the 2026-10-19 experiment
evidence block). What SURVIVES from it: the tripwire is genuine (it FAILS on a
synthetic `_layout` build), `docker/patch-kit-fork.js` stays deleted, and the
historical 1.3.10 controls are the standing downgrade evidence. The original
decided text follows, unedited:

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

**FORMERLY DECIDED — build the frontend on the HOST, carry it in (REVERSED 2026-10-19; text kept verbatim below):**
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


---

## POSTSCRIPT (2026-10-19) — superseded by the data-root card (`docs/stories/data-root-one-mount.md`)

This card described the THREE-mount deploy topology; it ran until the data-root
card collapsed it. What changed, pointers only — the body above stays as
written (it is its own slice's history):

1. **One runtime mount**: `./data:/app/data` (single bind) replaces all three —
   the `app_data:/data` named volume, the `./config:/app/apps/server/config`
   operator-layer bind, and the `./import-data:/import-data:ro` bind. The whole
   repo-root `data/` tree is the runtime state: tracked layer at
   `data/config/kpis/` (conf.yaml included), `data/duckdb/`, `data/import/`,
   `data/assets/{reports,plots}`.
2. **The `/data` ownership bake is retired**: the `RUN mkdir -p /data && chown
   bun:bun /data` line (which this card did NOT introduce but its compose used,
   named-volume first-init) is deleted — with a named bind mount, ownership is
   the HOST's statement: `chown -R 1000:1000 ./data` (uid 1000 = container
   `bun`).
3. **Path keys moved to `.env-deploy`, cwd-relative** (same values as dev's
   root `.env`: `CONFIG_ROOT=../../data/config/kpis`, `DUCKDB_PATH=…
   ../../data/duckdb/bi.db`, `OPS_*`/`DOCS_*` → `../../data/import/…`); with
   cwd `/app/apps/server` they all land inside the mount. `compose environment:`
   keeps only `CHROMA_HOST`/`OLLAMA_BASE_URL`; the old `DUCKDB_PATH=/data/bi.db`
   entry is gone. In-place upgrade: move `./config/` → `./data/config/`,
   `./import-data/` → `./data/import/`, `chown -R 1000:1000 ./data`, then `up`
   — README carries the full "Upgrading from the three-mount layout" steps.
4. **`DATABASE_URL` host is `postgres`** (the compose service name), not
   localhost — the healthcheck cannot go green otherwise.
5. **Conf `reports:`/`plots:` spellings changed**: this card's
   `/data/reports` + `/data/plots` container-absolute conf keys are superseded
   by `../../data/assets/reports` + `../../data/assets/plots` — cwd-relative,
   IDENTICAL to dev, so one conf.yaml serves both.
6. **`.dockerignore`**: one `data/` rule excludes the whole tree from the build
   context (replacing this card's `apps/server/config` + runtime-data block);
   an image run without the mount fails loudly at boot, which is honest.
7. **The regen one-shot keeps its shape and contract** (`-T` + `< /dev/null`
   both load-bearing) — staging now happens inside the mount
   (`/app/data/config/kpis`), so the archive/rename stays same-filesystem
   (atomic).
