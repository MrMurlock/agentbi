#!/usr/bin/env bash
# Host-side SPA build for the Docker image (docs/stories/docker-sameorigin-deployment.md).
#
# Why host, not in-image: building the SPA inside the oven/bun container needs a
# fork patch (kit's worker_threads postbuild handoff drops its
# result/exit events under container bun — still broken in latest kit 3.1.0,
# verified with a no-patch control image) AND still emits the wrong css-chunk
# name (_layout.<hash>.css vs the host's 0.<hash>.css) because rolldown's css
# chunking diverges only in the container. The host is the one environment that
# builds the SPA both completely and correctly, so it is the single source; the
# image COPYs this output verbatim (no in-image build, no patch).
#
# Emits apps/frontend/build (already gitignored — never committed). Exits
# non-zero unless the emitted build passes the reference-resolves tripwire, so
# a broken SPA cannot reach the image.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "build-frontend: clean-building apps/frontend"
rm -rf apps/frontend/build apps/frontend/.svelte-kit
bun --filter=frontend run build

echo "build-frontend: gating on reference-resolves tripwire"
bun docker/check-immutable-assets.mjs apps/frontend/build

echo "build-frontend: OK — apps/frontend/build is staged for the image COPY"
