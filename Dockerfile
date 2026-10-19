# syntax=docker/dockerfile:1
# Multi-stage build. Base family is pinned for a reason: chromadb@3.5 native
# bindings (onnxruntime-node / sharp prebuilds) are glibc-only — no alpine.
#
# Pin: oven/bun:1.4.3-debian on BOTH stages. This is a deliberate bump off the
# repo's `packageManager: bun@1.3.10`: bun 1.3.10's worker_threads postbuild
# handshake in @sveltejs/kit silently no-ops inside the container (vite exits 0
# after "Analysing routes", the SPA is never written, and the css-chunk name
# comes out wrong). Bun 1.4.3 fixes both — see docs/stories/docker-sameorigin-deployment.md.
# A base BELOW 1.4.x re-encounters that silent no-build; the reference-resolves
# tripwire gate below is the standing defense. `oven/bun:latest` is debian but
# MOVES, so it is NOT the pin; `-debian` is the explicit glibc tag spelling.

FROM oven/bun:1.4.3-debian AS build
WORKDIR /app
# The .dockerignore prunes secrets/state; everything the build needs
# (source, package.json files, bun.lock, prisma config + schemas, vite config,
# packages/*/src) is copied as one stage.
COPY . /app

# Repo-root install (workspaces, --frozen-lockfile).
RUN bun install --frozen-lockfile
# Generate the Prisma client into the source tree (src/infra/db/generated,
# gitignored): offline WASM, devDependency, no DATABASE_URL needed.
RUN bun run db:generate
# SPA built IN-IMAGE (turbo build → apps/frontend/build). No kit-fork patch:
# the 1.4.x base builds kit's postbuild correctly. `node` resolves in this
# image via bun's node→bun fallback symlink, so the tripwire below can run it.
RUN bun run build
# Reference-resolves TRIPWIRE GATE: fails the docker build loudly if any
# /_app/immutable/** asset referenced by index.html is missing (the exact
# silent failure a <1.4.x base would produce). Validates the artifact this
# image will actually serve.
RUN node docker/check-immutable-assets.mjs apps/frontend/build
# Leftover builder-stage cache (turbo's own local cache): skimmed.
RUN rm -rf /app/.turbo /app/apps/*/.turbo /app/packages/*/.turbo

FROM oven/bun:1.4.3-debian AS runtime
WORKDIR /app
# The prisma CLI is a devDependency (bun.lock spans it), so the final image
# carries the FULL node_modules tree — in-container `migrate deploy` (db:migrate:prod) requires it.
# The SPA (apps/frontend/build) and the generated Prisma client flow through
# this copy from the build stage; build/ is world-readable, so the non-root
# runtime reads it without a --chown.
COPY --from=build /app /app

# ── No ownership trick is baked: the old `mkdir /data && chown` line existed
# ONLY to seed a named `app_data` volume's first-init ownership, and that
# volume is retired — the single bind `./data:/app/data` keeps host ownership,
# stated once by the host: `chown -R 1000:1000 ./data`.

WORKDIR /app/apps/server
EXPOSE 3000
USER bun
CMD ["bun", "run", "start"]
