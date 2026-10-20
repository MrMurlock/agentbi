# One `data/` root: one folder = one mount, tracked layer intact

- Status: Done

## Outcome

All runtime state lives under the repo-root `data/` tree: the tracked metric layer at
`data/config/kpis/` (git-tracked, fresh clone still boots without generating), DuckDB at
`data/duckdb/`, import inputs at `data/import/`, and redactor/plot output at
`data/assets/{reports,plots}`. Dev is native `bun run start` against that tree, driven by ONE
root `.env` whose five path keys (`CONFIG_ROOT`, `DUCKDB_PATH`, `OPS_SCHEMA_PATH`,
`OPS_EXCEL_PATH`, `DOCS_IMPORT_PATH`) are cwd-relative and therefore identical to prod's.
Prod collapses from three mounts (named `app_data` volume + `./config` bind + `./import-data`
bind) to ONE bind mount `./data:/app/data`, with host-side `chown -R 1000:1000 ./data`
replacing the named-volume `mkdir+chown` image trick. Parity is defined as identical env keys +
identical conf, not identical mounts.

Non-goals: no production TypeScript **behavior** change — the resolver, `main.ts` routing, and
boot logic stay untouched; slice 3 only repoints boot-error *strings* and comments (`main.ts:82`,
`serve.ts:68`, `resolve-paths.ts:95`). `docker-compose.yml` (dev infra) stays as-is; the
resolver's defaults stay unchanged and untested against the new tree (env-only routing).

## Scenarios

- Given a fresh clone, when `bun run test` runs, then the tracked-catalogue case passes reading
  `data/config/kpis/domains` (six thesis domains incl. `comercial`) — the "fresh clone boots
  without generating" invariant survives the move.
- Given the root `.env` with the five relative path keys, when dev runs `bun run start`
  (cwd `apps/server`), then boot resolves the layer at `../../data/config/kpis` and DuckDB at
  `../../data/duckdb/bi.db`, and no `apps/server/config|data|reports|plots` path is touched.
- Given the moved layer with `generated.log` present, when boot runs, then no generation fires —
  the log's existence trigger reads the new root, and the populated layer serves.
- Given a `write_report` or `create_plot` call, when either composes, then output lands in
  `data/assets/{reports,plots}` via the conf `reports:`/`plots:` sections (relative → cwd), on
  host in dev and through the bind mount in prod.
- Given `docker compose -f docker-compose.deploy.yml up`, when the app starts, then `docker
  inspect` shows exactly one bind mount `./data:/app/data`, the healthcheck goes green, and no
  `app_data` / `./config` / `./import-data` mount exists.
- Given `docker compose -f docker-compose.deploy.yml build`, when the image is built, then
  nothing under `data/` enters the context — mutable state and the operator layer are never baked.
- Given `bun run db:ops:import` with no args in dev, when it runs, then it defaults to
  `../../data/import/*` (stop-the-server-first rule unchanged).

## Constraints

- `ConfigLoader` layout contract (`packages/config/src/config-loader.ts`): `conf.yaml` must sit
  INSIDE the layer root beside `domains/` and `kpis/` — the user's current
  `data/config/conf.yaml` + `data/config/kpis/{domains,kpis}` violates it and is fixed in slice 1.
- `resolve-paths.ts` takes configured env values verbatim (no resolve, no guard) and defaults to
  cwd-relative paths; cwd must remain `apps/server` (skills, `staticBuild` derive from it).
- Conf `reports.path`/`plots.path` are composed in `main.ts` (absolute verbatim, relative vs
  cwd) — the only reports/plots override, and not env-keyed.
- The metric layer's tracked-in-git invariant (fresh clone boots as-is) is load-bearing; only
  `layer.bak/`, the DuckDB file, assets and import inputs are gitignored under `data/`.
- DuckDB single-writer: imports run with the app stopped (unchanged).
- Docker base pins and the in-image SPA build + immutable-assets tripwire are unchanged
  (`docker-sameorigin-deployment.md`, superseded only where this card says so).

## Delivery slices

1. **Dev one-layout slice** — re-track the layer at `data/config/kpis/` (conf.yaml moves DOWN
   into it; 35 tracked files as one unit via `git add -A apps/server/config data/config`, rename
   detection records the move); add `reports:`/`plots:` sections pointing at
   `../../data/assets/{reports,plots}`; root `.gitignore` gains the selective `data/` rules
   (ignore `/data/duckdb/`, `/data/assets/`, `/data/import/`, `/data/config/kpis/layer.bak/`);
   root `.env` + `.example_env` carry the five relative keys; `apps/server/.env` is recreated as
   a symlink → `../../.env` (the standard dev setup step, untracked); `apps/server/package.json`
   import defaults repoint to `../../data/import/…`; `boot.test.ts:426,722` repoint to
   `data/config/kpis/domains`; `run-pilot.ts:515` repoints; stale root `./config/` deleted
   (host hygiene). — verification: `bun run test` from root is green (tracked-catalogue case
   passes at the new path); manual `bun run dev` boots against `data/` after `bun run infra:start`.
2. **Prod one-mount slice** — `docker-compose.deploy.yml`: single bind `./data:/app/data`, delete
   the `app_data`/`./config`/`./import-data` volumes and the `app_data` declaration, drop
   `DUCKDB_PATH` from `environment:` (it lives in `.env-deploy` now), keep `CHROMA_HOST` /
   `OLLAMA_BASE_URL` as the only prod-vs-dev value deltas, fix the stale `.example_env` comment;
   `Dockerfile:50` `RUN mkdir -p /data && chown bun:bun /data` removed (dead named-volume trick;
   host `chown -R 1000:1000 ./data` is the ownership statement); `.dockerignore` gains one `data/`
   rule and drops the stale `apps/server/config|data|reports|plots` block; `.env-deploy` path keys
   set to the same relative values as dev, and `.env-deploy`'s `DATABASE_URL` host corrected to
   `postgres` (the compose service name) — it is currently a copy of dev's `localhost:5432` and
   the healthcheck cannot go green without it. The regen one-shot is part of this slice's
   observable surface: `docker compose -f docker-compose.deploy.yml run --rm -T app bun run
   start -- --force-kpi-gen --cli < /dev/null` (both `-T` and `< /dev/null` are load-bearing —
   `-T` alone does NOT close stdin) — it inherits `env_file`, stages under `/app/data/config`
   inside the mount, and the archive/rename steps stay same-filesystem (atomic).
   — verification: manual-observable — image build with
   `data/` absent from context, `docker inspect` shows one mount, healthcheck green, a redactor
   report lands on host `./data/assets/reports`, and the regen one-shot completes with the layer
   archived to `data/config/kpis/layer.bak/` on host.
3. **Docs + stale-reference slice** — repoint `main.ts:82` and `serve.ts:68` boot-error strings and
   the `resolve-paths.ts:95` comment to the root `.example_env`; update `README.md`,
   `apps/server/README.md`, `AGENTS.md` (incl. the false "apps/server/.env exists" claim — now:
   root `.env` + the `apps/server/.env` symlink), root `.example_env` path comments,
   `docs/PROJECT.md`, `docs/CONTEXT.md`; append a superseding postscript to
   `docs/stories/docker-sameorigin-deployment.md` (history cards stay untouched otherwise). The
   docs must state the wrong-cwd sensitivity explicitly: every entry resolves `../../data`
   against cwd, so the standing constraint is cwd=`apps/server` (dev) / `/app/apps/server`
   (prod) — running any entry from the repo root would resolve `../../data` two levels ABOVE the
   repo and a cold start would generate a layer there — and that boot logs the resolved root
   line (`Metric layer root:`) so an operator catches a wrong-cwd run in the log.
   — verification: `grep -r "apps/server/config/kpis\|apps/server/.example_env\|/data/reports"`
   sweep is clean outside history cards; `bun run test` still green (strings only).

## Verification

- Profile: local-real (offline `bun run test` from root) + manual-observable for the docker slice.
- Evidence: the boot.test tracked-catalogue case reading `data/config/kpis/domains` proves the
  git-tracking invariant offline; `bun run dev` against `data/` proves dev routing; a green
  deploy stack with a one-mount `docker inspect` and a report materializing on host `./data/assets/`
  proves prod topology. `resolve-paths.test.ts` default pins and the `data-access.test.ts` text
  ban stay green untouched, proving zero resolver change.
- Rationale: the resolver and its defaults are the app's one statement of where things are; the
  change is pure routing at the seams it already exposes (env keys, conf sections, ignore files,
  compose). Suites run offline; the Chroma-dependent `embeddings.integration.test.ts` self-skips
  when Chroma is down (run `bun run infra:start` for it).

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Where the metric layer root is | Env values in `.env` / `.env-deploy` (`CONFIG_ROOT=../../data/config/kpis`), read by the UNCHANGED `resolve-paths.ts` | verbatim env-string contract | conf.yaml, boot | boot.test tracked-catalogue case; resolve-paths default pins stay green |
| Where reports/plots output goes | `data/config/kpis/conf.yaml` `reports:`/`plots:` sections; composed by `main.ts` (`resolveReportsDir`/`resolvePlotsDir`) | conf schema (`kpi.schema.ts`) — identity-only, no permission | schema, main.ts | conf validates at boot; report lands in `data/assets/reports` |
| What git tracks under `data/` | Root `.gitignore` selective rules (+ `apps/server/.gitignore` cleanup) | ignore-file seam | git | fresh-clone `bun run test`; `git status` clean on mutable `data/` |
| What the image carries | `.dockerignore` single `data/` rule | build-context seam | docker build | build succeeds without `data/`; no baked layer to rot |
| Prod topology (one mount, one env) | `docker-compose.deploy.yml` + `Dockerfile` (mkdir/chown line removed) + `.env-deploy` | bind mount `./data:/app/data`; `env_file`; host `chown -R 1000:1000 ./data` | compose | `docker inspect` one mount; healthcheck green |
| Dev env identity | Root `.env` (the ONE file) + `apps/server/.env` symlink → `../../.env` | Bun cwd auto-load seam | Bun | dev boot reads root `.env` from cwd `apps/server` |
| Import defaults | `apps/server/package.json` `db:ops:import` / `db:docs:import` | script-level `${VAR:-default}` env defaults | scripts | no-arg import run reads `data/import/` |
| Defaults deliberately NOT changed | `resolve-paths.ts` (no fs touch, defaults intact), `main.ts`, `docker-compose.yml`, boot | — | — | existing tests pin them green |

### Illustrative shape

No new modules. The whole change is values at existing seams:

```yaml
# data/config/kpis/conf.yaml (moved DOWN one level; layer root = CONFIG_ROOT value)
reports: { path: "../../data/assets/reports" }
plots:   { path: "../../data/assets/plots" }
```

```bash
# .env (dev) == .env-deploy path block (prod) — identical relative values, cwd decides the base
CONFIG_ROOT=../../data/config/kpis
DUCKDB_PATH=../../data/duckdb/bi.db
OPS_SCHEMA_PATH=../../data/import/schema.sql
OPS_EXCEL_PATH=../../data/import/ops_db_export.xlsx
DOCS_IMPORT_PATH=../../data/import/company-context
```

```yaml
# docker-compose.deploy.yml — the ONE runtime mount
volumes:
  - ./data:/app/data
```

### Design constraints

- Coordination hidden from callers: cwd-relativity is the trick — `../../data/...` lands on repo
  root `data/` from `apps/server` (dev) and on `/app/data` from `/app/apps/server` (prod), so one
  `.env` + one `conf.yaml` serve both; only the service-hostname values differ.
- Responsibilities deliberately separated: path routing (env values) vs path policy (resolver,
  untouched) vs image contents (`.dockerignore`) vs runtime topology (compose) — four seams,
  each owned by one file.
- Public surface justified by: the layer stays ONE self-contained directory (conf.yaml beside
  `domains/`/`kpis/`/`generated.log`), so boot's existence-trigger and the tracked-layer
  invariant move as a unit.
- Existing capabilities evaluated: Bun's cwd `.env` auto-load (the symlink uses it), compose
  `env_file` + `environment` merge (path keys in the file, hostname deltas in the block), Docker
  bind-mount uid semantics (host chown replaces the volume first-init trick).

### Alternatives considered

- Conf placement (a) flatten to `CONFIG_ROOT=data/config` (conf.yaml + `domains/` + `kpis/` as
  siblings) vs (b) move `conf.yaml` down into `data/config/kpis/`: (a) is a naming collision
  minefield (the existing wrapper dir IS named `kpis/`) for zero gain; (b) is one `mv`, keeps the
  layer as one dir, and matches the old layout shape. — Decision: (b), `CONFIG_ROOT=../../data/config/kpis`.
- Bake the tracked layer in the image vs bind-only: the bind mount at `/app/data` shadows any
  baked copy, so baking is dead weight with silent-rot risk. — Decision: exclude all of `data/`
  from the context; an image run without the mount fails loudly at boot, which is honest.
- Dev `.env`: recreate `apps/server/.env` as a real file vs symlink vs `dotenv-cli` (already a
  root dep): two real files breaks the one-env intent; `dotenv -e` with a missing file is a prod
  `CMD` hazard (`.env*` is dockerignored). — Decision: symlink (one file, zero script change,
  prod immune), documented as the standard dev setup step.
- Path keys in compose `environment:` vs `.env-deploy`: the file keeps prod values in one place
  with the same relative spellings as dev. — Decision: `.env-deploy` carries the path block;
  `environment:` keeps only `CHROMA_HOST`/`OLLAMA_BASE_URL`.

---

## POSTSCRIPT (2026-10-19) — conf geometry superseded by `docs/stories/config-folder-root-and-agent-assets.md`

The body above records what THIS card did — including two claims now superseded
by the NEXT card, kept as written (history):

1. **"conf.yaml beside domains/ and kpis/"** no longer holds: `CONFIG_ROOT`
   names the CONFIG FOLDER (`../../data/config`), conf.yaml reads at the folder
   (`data/config/conf.yaml`), and the layer is DERIVED as `<CONFIG_ROOT>/kpis`.
   A tree still laid out with conf inside the layer root hard-fails at boot,
   naming the migration (`apps/server/src/boot.ts`'s pre-mkdir guard).
2. **Agent assets grew their own seams**: `PROMPTS_PATH`/`SKILLS_PATH` mount
   `data/config/{prompts,skills}` over the tracked in-repo fallbacks — the
   folder above the layer now carries config + agent assets; the layer's sense
   of "one self-contained directory" (constraint line) narrows to the layer
   content only.
