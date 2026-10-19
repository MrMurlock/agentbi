# syntax=docker/dockerfile:1
# Multi-stage build. Base family is pinned for a reason: chromadb@3.5 native
# bindings (onnxruntime-node / sharp prebuilds) are glibc-only — no alpine.
# Pin: oven/bun:1.3.10-debian (matches the repo's `packageManager: bun@1.3.10`
# field; the debian family is the explicit tag spelling of the default).

FROM oven/bun:1.3.10-debian AS build
WORKDIR /app
# The .dockerignore prunes secrets/state; everything the build needs
# (source, package.json files, bun.lock, prisma config + schemas, vite config,
# packages/*/src -- which documents the Context hygiene contract) is copied as one stage.
COPY . /app

# Repo-root install (workspaces, --frozen-lockfile).
RUN bun install --frozen-lockfile
# Generate the Prisma client into the source tree (src/infra/db/generated,
# gitignored): offline WASM, devDependency, no DATABASE_URL needed.
RUN bun run db:generate
# The SPA is NOT built here: it is built on the HOST by docker/build-frontend.sh
# (`bun run build:frontend:prod`) and carried in as a prebuilt artifact by the
# runtime COPY below. In-image kit builds are abandoned on purpose — kit's
# worker_threads postbuild handoff drops its result/exit events under container
# bun (still broken in latest kit 3.1.0; a no-patch control image reproduces the
# silent no-build), and even with that patched the container emits the wrong
# css-chunk name. The host is the single source of truth for the SPA.
# Leftover builder-stage cache (turbo's own local cache from db:generate): skimmed.
RUN rm -rf /app/.turbo /app/apps/*/.turbo /app/packages/*/.turbo

FROM oven/bun:1.3.10-debian AS runtime
WORKDIR /app
# The prisma CLI is a devDependency (bun.lock spans it), so the final image
# carries the FULL node_modules tree — in-container `migrate deploy` (db:migrate:prod) requires it.
COPY --from=build /app /app

# Prebuilt SPA (host-built by docker/build-frontend.sh): copied from the build
# context, NOT built here. `.dockerignore` deliberately carries apps/frontend/build.
# --chown=bun:bun so the non-root runtime can read it (same uid-1000 invariant as
# /data). A missing host build makes this COPY fail LOUDLY, so an unstyled or
# absent SPA can never ship silently.
COPY --chown=bun:bun apps/frontend/build /app/apps/frontend/build

# ── BINDING (verified): mkdir / needs root. RUN executes as the active USER,
# so this ownership must happen BEFORE `USER bun` so named-volume first-init
# inherits the (bun:bun, uid 1000) ownership into an empty /data volume.
RUN mkdir -p /data && chown bun:bun /data

WORKDIR /app/apps/server
EXPOSE 3000
USER bun
CMD ["bun", "run", "start"]
