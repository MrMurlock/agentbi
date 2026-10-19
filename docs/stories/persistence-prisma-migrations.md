# Persist Postgres with Prisma migrations instead of `db push`

- Status: Done

## Outcome

The app's Postgres schema is owned by **Prisma migrations**: a committed,
versioned migration history under `apps/server/src/infra/db/prisma/migrations/`,
applied with `prisma migrate deploy` (one-shot, in-container for deploy, on the
host for dev) instead of the schema-sync `prisma db push`. Schema changes
become reviewable, replayable artifacts rather than an imperative that mutates
a live DB out-of-band.

Observable: a fresh database reaches a fully-working schema via
`bun run db:migrate:prod` alone; the deploy runbook's schema step is
`migrate deploy` executed BEFORE the app's first boot; the checked-in migration
history is complete and current; `db:push`/`db:pull` are retired from the
command surface (see Module Map — the authority decision is recorded there,
not deferred to a slice).

Non-goals: no change to `saver.setup()` (it stays — see Constraints), no change
to the KPI/DuckDB layer, no application-code change (the Postgres-only
`/api/health` probe is an explicitly ACCEPTED residual — see Verification),
no seed data (the seed file stays empty), and no adoption of `prisma migrate`
for anything but the Postgres persistence.

## Scenarios

- Given a fresh empty Postgres, when `bun run db:migrate:prod` runs, then all
  5 tables (`Session` + the 4 checkpoint tables) and `_prisma_migrations` exist,
  and the server boots with sessions REST working.
- Given a fresh empty Postgres, when the server boots FIRST (no `migrate
  deploy`), then `saver.setup()` creates only the 4 checkpoint tables, `Session`
  is absent, sessions REST fails, and `/api/health` still answers 200 — health is
  a `SELECT 1` liveness probe and does NOT prove schema. This is the reason the
  runbook must deploy migrations before first boot.
- Given a database whose tables exist WITHOUT `_prisma_migrations` rows —
  push-created OR a DB the app booted on before any schema step (`saver.setup()`
  creates the 4 checkpoint tables; the CURRENT README tells operators to boot
  first) — when `migrate deploy` runs, then it FAILS with `relation already
  exists` (the init migration's `CREATE TABLE` are unguarded) and `prisma
  migrate status` reports the history as not applied; the documented recovery is
  `prisma migrate resolve --applied <the single init folder under migrations/>`
  (baseline), after which deploy is a no-op and future migrations apply cleanly.
  The folder is referenced GENERALLY — resolved via `prisma migrate status` —
  with the actual name shown only as an
  example, so recovery text never pins a timestamp. The tracked folder today is
  `20261019030658_init_migration` — an example, not the reference.
- Given the deploy compose stack, when the runbook is followed, then
  `run --rm app bun --filter=server run db:migrate:prod` applies migrations
  against the `postgres` service (config discovered from `prisma.config.ts`,
  whose paths resolve relative to the config file) BEFORE `up -d app`, with
  `prisma migrate status` run as the runbook precondition (empty history on a
  fresh DB) and as post-baseline confirmation (init shown applied, no FAILED
  migration row blocking future deploys).
- Given the EXISTING dev compose Postgres created by the historical `db push`,
  when the app team first adopts migrations, then the recommended first run is
  the DEV baseline (`bunx prisma migrate resolve --applied <init folder>`
  against the dev DB — symmetric with the deploy recovery, NO data loss), and
  NEVER `migrate dev` against an unbaselined push-created DB: Prisma prompts a
  RESET that destroys dev Session/checkpoint rows. Wiping the dev DB is an
  accepted verification cost for this change (cheap, disposable dev data), but
  the operator path documented is the non-destructive baseline.
- Given the dev compose stack, when the schema changes and
  `bun run db:migrate:dev` runs, then a NEW migration is authored against the
  dev database (drift detected via a shadow database), and the generated folder
  is committed.
- Given the migrations directory, when a fresh clone builds the image, then the
  history is present in the build context and in the runtime image, so
  in-container `migrate deploy` works (today the directory is git-untracked and
  would be absent from a clone).

## Constraints

- `saver.setup()` (LangGraph `PostgresSaver`) is **kept and still runs**
  unconditionally at `openPersistence`. It does three things migrations do not:
  `CREATE SCHEMA IF NOT EXISTS public`, seeds `checkpoint_migrations` v0..5
  (the init migration inserts no rows), and is LangGraph's own forward-migration
  seam. Migrations own the 4 checkpoint tables' existence; `setup()` owns their
  version bookkeeping.
- The init migration's `CREATE TABLE` are **unguarded** (no `IF NOT EXISTS`), so
  `migrate deploy` is a first-boot-only step on a fresh DB and needs baselining
  on ANY tables-without-history DB (push-created or boot-before-migrate). This
  is inherent to Prisma's history model.
- Prisma 7: `prisma generate` is offline (WASM, no `DATABASE_URL`); `migrate
  deploy` needs only `datasource.url` + network to the target (no shadow DB);
  `migrate dev` needs a shadow database and a reachable dev Postgres, and will
  want to RESET a push-created dev database unless baselined.
- The runtime image must carry the prisma CLI (already true — devDependency
  kept) AND the committed migrations directory (`.dockerignore` does not exclude
  it; the directory must be tracked for a clone build to include it).
- No test, gate, boot path, or CI currently references `db push` (grep-verified),
  so this is a documentation + command-surface + migration-history change, not a
  code-behavior change.
- The `no migration folders` assertions across AGENTS.md, README.md, and two
  story cards become FALSE and must be corrected in the same change — see the
  Verification section for the full-correction grep.

## Delivery slices

**Both slices land as ONE change** (no delivery pause between them — the seam
must not exist half-corrected).

1. **Command surface + authority decision + history commit** — commit
   `apps/server/src/infra/db/prisma/migrations/` (the existing init migration is
   complete and current: 5 tables matching both schema files byte-for-byte);
   keep the two already-added `db:migrate:prod` / `db:migrate:dev` scripts (root
   + `apps/server`); RETIRE `db:push` and `db:pull` from both package.json files
   (root:21, apps/server:8) — the Module Map records this decision. Slice 1 is
   one coherent responsibility: the command surface, the schema-authority
   decision, and the committed history land together. Exit criteria include the
   invariant corrections below becoming TRUE of the repo. Verification: the
   dev-baseline first run (non-destructive) over the existing dev Postgres
   yields all 5 tables + `_prisma_migrations`; additionally a wiped dev Postgres
   proves the fresh-clone path (wiping is an accepted cost — dev data is
   disposable, the documented operator path needs no wipe); `bun --filter=server
   run test` stays green.
2. **Reorder the deploy runbook + correct every invariant site** — README
   deploy section moves `migrate deploy` BEFORE first boot (drops the `restart
   app` step), adds the condition-based baseline-recovery path; every
   actionable `db push` instruction is corrected — README.md, AGENTS.md
   (Prisma specifics + Docker lifecycle + command list), Dockerfile comment,
   `docker-sameorigin-deployment.md` (ONLY its status line gains a supersession
   note + its five actionable instruction lines; its historical
   Verification/Alternatives prose stays untouched — it records delivered work
   + a user-approved deferral), and `api-server-03-persistence.md`; `persistence/index.ts` comment updated —
   verification: fresh-deploy dry run from the README (`migrate status` →
   migrate → up → health 200 → sessions REST works) plus the residual-aware
   grep pass condition below.

## Command surface (verified during shaping — bind the runbook to these)

- `bun run db:migrate:prod` (root or `apps/server`) = `prisma migrate deploy` — the ONLY deploy verb. It reaches the local CLI through the workspace script, and reads the datasource URL from `prisma.config.ts` (`process.env DATABASE_URL`) — NOT from a positional or `--url`.
- `bun run db:migrate:dev` = `prisma migrate dev` (authoring; shadow DB).
- `migrate status` and `migrate resolve` have **no script** and `prisma` is **not on PATH** — the runbook must invoke the local binary: `cd apps/server && ./node_modules/.bin/prisma migrate status` and `./node_modules/.bin/prisma migrate resolve --applied <init folder>`. In-container the same path resolves as `/app/apps/server/node_modules/.bin/prisma` (runtime image keeps node_modules).
- The datasource URL is fixed by `prisma.config.ts` from `DATABASE_URL`; there is no `--url`/positional override on these verbs, so `DATABASE_URL` (or `.env-deploy` in the container) is the single lever. The verification commands below bind to `.env-deploy`, which is what the deploy compose actually injects.

## Verification

- Profile: **integration** for slice 1 (real Postgres via the dev compose
  stack — the schema's only faithful source of truth is an actual database),
  **manual-observable** for slice 2 (the runbook order and the fresh-deploy dry
  run are operator steps; no CI exists to automate them).
- Evidence: slice 1 = dev-baseline on the EXISTING dev Postgres (`migrate
  resolve --applied` → `migrate deploy` no-op → sessions REST answers) AND the
  wiped-DB run (`bun run db:migrate:prod` → all 5 tables + `_prisma_migrations`);
  slice 2 = the README dry run reproduces migrate-before-boot, and a repo-wide
  residual-aware grep over `docs/ README.md AGENTS.md Dockerfile` for
  `db.?p(ush|ull)`: PASSES when no *actionable instruction* site remains — the
  surviving hits are confined to (a) this card's own prose, (b) the docker
  card's supersession note, and (c) the docker card's untouched historical
  Constraints/Alternatives sections. `db:pull` coverage is the AGENTS.md
  command-list edit (slice 1 exit criteria), not the grep.
- Integration proof of the recovery path (slice 1): pre-existing tables without
  `_prisma_migrations` rows → `migrate deploy` FAILS `relation already exists`
  → `prisma migrate status` shows history not applied → `migrate resolve
  --applied <init folder>` → `migrate status` shows the init applied, no FAILED
  row → `migrate deploy` is a no-op → authoring one throwaway follow-up
  migration (`migrate dev`) applies cleanly.
- Accepted residual: `/api/health` stays a Postgres-reachability probe only and
  cannot detect schema drift (the scenarios above show the concrete masking).
  The detector for the failure mode is the sessions-REST check in the dry run.
  A schema-aware probe would be application code, gated on explicit user
  approval per the deploy card's app-code decision — NOT part of this change.
- Rationale: a migration's correctness is a property of a real database, so the
  dev compose Postgres is the highest faithful seam; the runbook order is a
  human-executed sequence whose failure mode (boot-before-deploy → `relation
  already exists`) is only observable live.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Schema history authority | `apps/server/src/infra/db/prisma/migrations/` (committed) | versioned migration folders applied by `prisma migrate deploy`; init folder referenced GENERALLY in all docs | the two `.prisma` schema files | wiped-DB `migrate deploy` |
| Schema-absence authority — DECISION | retired `db:push` + `db:pull` scripts (both package.json files: root:21, apps/server:8) | scripts DELETED, not kept as dev conveniences: `db push` against a migrate-managed DB silently desyncs `_prisma_migrations`; `db pull` introspects past history (same drift) | prisma CLI (kept, for `migrate` verbs only) | residual-aware `db.?p(ush|ull)` grep proves no *actionable* site instructs either script (surviving hits = this card's prose + the docker card's supersession note + its untouched historical sections); `db:pull` coverage = the AGENTS.md command-list edit |
| Apply migrations (deploy) | `db:migrate:prod` script (root + apps/server) | `prisma migrate deploy`, one-shot, needs only `DATABASE_URL`; preceded by `prisma migrate status` as the runbook precondition (NOT a gate — no CI) | prisma CLI (devDependency, kept in runtime image) | in-container `run --rm app … db:migrate:prod` |
| Author migrations (dev) | `db:migrate:dev` script | `prisma migrate dev`, shadow-DB drift detection | reachable, BASELINED dev Postgres | dev dry run |
| Checkpoint table bootstrap | `src/persistence/index.ts` (`saver.setup()`) — UNCHANGED | seeds `checkpoint_migrations`, `CREATE SCHEMA` | langgraph-checkpoint-postgres | existing persistence suite |
| Runbook ordering | README deploy section | `migrate status` → migrate → `up -d app`; condition-based baseline recovery for any tables-without-history DB | compose stack | fresh-deploy dry run |

### Illustrative shape

```yaml
# README deploy runbook — schema step BEFORE first boot
docker compose -f docker-compose.deploy.yml up -d postgres
docker compose -f docker-compose.deploy.yml run --rm app bunx prisma migrate status   # precondition: history state
docker compose -f docker-compose.deploy.yml run --rm app bun --filter=server run db:migrate:prod
docker compose -f docker-compose.deploy.yml up -d app     # boot seeds checkpoint_migrations
# recovery for a tables-without-history DB (push-created OR boot-before-migrate):
#   `prisma migrate status` confirms no applied history → baseline the init folder:
docker compose -f docker-compose.deploy.yml run --rm app bunx prisma migrate resolve --applied <init-folder>   # e.g. 20261019030658_init_migration — example, resolve via `migrate status`
docker compose -f docker-compose.deploy.yml run --rm app bunx prisma migrate status   # confirmation: applied, no FAILED row
# DEV first run on the existing push-created dev DB: the same `migrate resolve --applied` on the host (no data loss).
#   NEVER `migrate dev` unbaselined — Prisma prompts a RESET and destroys dev rows.
```

### Design constraints

- Coordination hidden from callers: the runbook and scripts express "make the
  schema so"; nothing in boot code learns about migrations (no boot-time
  `migrate deploy` — deploy stays an explicit operator step, matching the
  docker card's explicit-lifecycle decision).
- Responsibilities deliberately separated: migration HISTORY is owned by the
  committed folder; migration APPLICATION by the prisma CLI; checkpoint
  bookkeeping by `saver.setup()` (kept); liveness by `/api/health` (explicitly
  NOT schema-aware, accepted residual).
- Public surface justified by: two scripts on the existing `db:*` command
  surface; two scripts removed (`db:push`/`db:pull`); no new exported code.
- Existing capabilities evaluated: Prisma 7's history model (offline generate,
  shadow-DB dev drift detection, `migrate resolve` baselining, `migrate status`
  as the history-state oracle) is adopted rather than reimplemented;
  `saver.setup()` is retained for the three things migrations do not cover.

### Alternatives considered

- Keep `db push` (status quo): rejected — no versioned history, schema changes
  are unauditable out-of-band mutations.
- Keep `db push` as a dev-only convenience alongside migrations: REJECTED (this
  revision resolves the deferred decision) — two schema authorities; a dev
  `push` against a migrate-managed DB silently desyncs `_prisma_migrations`,
  and introspection (`db:pull`) drifts the same way past history. Both scripts
  are retired; `migrate dev` IS the dev convention.
- Drop `saver.setup()` now that migrations create the checkpoint tables:
  rejected — loses `checkpoint_migrations` seeding, `CREATE SCHEMA`, and
  LangGraph's forward-migration seam; migrations insert no version rows.
- Guard the init migration with `IF NOT EXISTS` so deploy can run after boot:
  rejected — diverges from Prisma's generated-history model and hides the
  baseline requirement instead of surfacing it.
- Run `migrate deploy` automatically at boot: rejected — violates the docker
  card's explicit-lifecycle decision (R1, no entrypoint orchestration).
- A schema-aware `/api/health`: rejected here — application code needs explicit
  user approval per the deploy card; accepted residual, detector = the dry
  run's sessions-REST check.
