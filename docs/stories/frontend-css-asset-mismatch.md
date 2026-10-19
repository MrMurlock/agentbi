# Frontend build: index.html references a css asset the bundler never emits (SPA loads unstyled)

- Status: Done — SUPERSEDED (in part): the "patch exists / verify in BOTH build
  contexts" constraints were overtaken by
  docs/stories/docker-sameorigin-deployment.md's REOPENED in-image build on a
  pinned `oven/bun:1.4.3-debian` base — the SPA is built in-image again (bun
  1.4.x fixes the worker no-build + css-chunk naming), the tripwire
  `docker/check-immutable-assets.mjs` now runs as an in-image BUILD GATE, and
  `docker/patch-kit-fork.js` + the host-build step are both deleted. See that
  card's slice-4 adoption section. The Scenarios/Constraints below stand as the
  record of what was believed then.

## Outcome

A clean `bun --filter=frontend run build` produces a self-consistent SPA: every
`/_app/immutable/**` asset referenced by `build/index.html` (css and js)
exists in the emitted asset tree, so the served SPA is styled. No visual or
functional regression anywhere else in the app.

Non-goal: the deployment card's artifacts (Docker/compose/runbook) are NOT
reopened here; the known cosmetic turbo `dist/**` vs `build/` outputs mismatch
is NOT fixed here unless the fix itself requires touching the build config; no
general asset-pipeline hardening beyond the missing-css inconsistency.

## Scenarios

- Given the current working tree, when a clean build runs (`rm -rf
  apps/frontend/build && bun --filter=frontend run build`), then
  `build/index.html` still references `_app/immutable/assets/_layout.ZFZDvDs4.css`
  while `build/_app/immutable/assets/` ships only `0.ZFZDvDs4.css` (same hash
  suffix, different base name) and `2.QE5ZuEV4.css` — the referenced file is
  absent and the SPA renders unstyled. (Reproduced and confirmed today on the
  host; byte-identical inside the docker image build, so the deployment work is
  NOT the cause.)
- Given a fixed build, when `build/index.html` is parsed, then every
  `/_app/immutable/**` asset reference it contains resolves to an existing file
  under `build/_app/immutable/**` — asserted mechanically, not by eyeball.
- Given the docker builder (`Dockerfile`, where `docker/patch-kit-fork.js` runs
  kit's postbuild IN-PROCESS instead of via its worker thread), when the fixed
  frontend build runs there, then the image's `apps/frontend/build` yields the
  SAME consistent reference-vs-asset set — the fix must hold in BOTH build
  contexts, and the deployment card's image must not regress.
- Given the served app after the fix, when a browser loads the SPA root, then
  the page renders with its stylesheet applied (manual visual check) and no
  other route or asset URL changes behavior.
- Given the check runs on an unstyled-reference build like today's, when the
  mechanical existence assertion executes, then it FAILS naming the missing
  reference — the check is a real tripwire, not a tautology.

## Constraints

- All changes stay inside `apps/frontend` (and, if strictly needed, its build
  config there). Any change to shared build tooling (turbo.json, root scripts,
  packages/*) requires re-review — escalate, don't absorb.
- Suspect area (per the deployment review): a svelte-vite CSS code-split /
  asset-naming mismatch between what kit's build expects to reference
  (`_layout.<hash>.css`) and what the bundler emits (`0.<same-hash>.css`,
  `2.<hash>.css`) — likely a chunk-name/entry-chunk naming interaction, not a
  random corruption: the shared hash proves the same source chunk.
- Docker-context invariant: `docker/patch-kit-fork.js` exists because kit's
  worker-thread postbuild handshake silently no-ops under oven/bun, so the
  image build runs kit's postbuild in-process. The fix must be verified in BOTH
  contexts (host build via the normal path, image build via the patched
  in-process path). If the root cause turns out to be an
  in-process-vs-worker divergence in kit — i.e. the patch is implicated — that
  is a RECONSIDERATION for the deployment card (docs/stories/docker-sameorigin-deployment.md),
  not something this card may silently absorb.
- Stack facts that bound the search: Vite 8 + SvelteKit 3 + Svelte 5, Tailwind
  4, adapter-static with fallback `index.html`, `ssr=false`, config inline in
  `vite.config.ts` (no svelte.config.js); output dir `build/` is gitignored.
- No repo linter/formatter/CI exists (the format/lint tasks are no-ops or
  broken repo-wide) — verification can only lean on the manual `bun` test/build
  run plus the mechanical check this card adds.
- No new dependencies unless the fix genuinely needs one, stated explicitly in
  the slice.


## Evidence (verified this session)

- **Root cause confirmed with zero source changes**: `git diff` over `apps/frontend/src` + `vite.config.ts` is empty; the root cause is the `@sveltejs/kit` **3.0.1 → 3.1.0** bump (kit ≤3.0.1 referenced `_layout.<hash>.css`, a filename the bundler never emits). That bump landed WITHIN an intentional FULL devDependency refresh of `apps/frontend` (a `bun update` of the workspace, user-approved): bits-ui, @lucide/svelte, svelte, vite, svelte-check, tailwindcss, @tailwindcss/vite, @sveltejs/vite-plugin-svelte, @types/bun, cn, @internationalized/date, @tailwindcss/typography, @sveltejs/adapter-static, @types/node — 14 deps in `apps/frontend/package.json` + `bun.lock`.
- **Tripwire is genuine**: `docker/check-immutable-assets.mjs` FAILS (exit 1, names the dangling `_layout.ZFZDvDs4.css`) on a synthetic old-style build and PASSES (17/17) on the clean 3.1.0 host build — not a tautology.
- **Both-context requirement satisfied** via the deployment card's then-current host-build+COPY design (HISTORICAL — since reversed to an in-image build on bun 1.4.x, where the tripwire runs as a build gate): the image carried the host build verbatim, and the tripwire run inside the image passed **17/17** — host and image agreed, no in-image kit build, no patch.
- The card's anticipated hazard (patch in-process-vs-worker divergence) was real; the resolution moved through a host-build+COPY design and has SINCE REVERSED to an in-image build on bun 1.4.x (see docker-sameorigin-deployment.md's reopened slice 4), not absorbed silently.

## Root cause (established during implementation)

The dangling reference was **upstream kit**, not this repo's config: with
`@sveltejs/kit@3.0.1` the build's `index.html` referenced
`/_app/immutable/assets/_layout.<hash>.css`, a filename the bundler never emits
(it emits `0.<same-hash>.css` / `2.<hash>.css`). Verified by **zero source
changes**: `git diff` over `apps/frontend/src` and `vite.config.ts` is empty,
and the root cause is the `@sveltejs/kit` **3.0.1 → 3.1.0** bump
(`apps/frontend/package.json`; `bun.lock` reshuffles because the transitive dep
`runed` still nests its own kit 3.0.1). The bump itself landed within a
user-approved full devDependency refresh of the frontend workspace (14 deps —
the full set is listed in the Evidence above; the kit bump is the root-cause
carrier). Post-bump the reference and the emitted
tree agree (`0.ZFZDvDs4.css`). The tripwire is the durable guard.

## Delivery slices

1. **Mechanical consistency check + root-cause fix** (expected structural
   LOCAL — omitted deliberately, no Module Map; a likely fix is a
   naming/absolute-css config or a kit-version/config adjustment inside
   `apps/frontend`) — smallest loop: reproduce the mismatch, bisect the cause
   across svelte-vite's `cssCodeSplit` / `chunkFileNames` /
   `entryFileNames` naming and kit's postbuild asset rewrite under this
   toolchain, apply the minimal in-repo correction, and add the parsing script
   asserting references-resolve for every immutable asset in
   `build/index.html`. Verification: the check fails pre-fix (today's build),
   passes post-fix, and the visual render is styled. **SHIPPED:** the tripwire is
   `docker/check-immutable-assets.mjs` (exit 1 names the dangling ref; verified it
   FAILS on a synthetic `_layout.<hash>.css` build and PASSES on the clean 3.1.0
   build — not a tautology).
2. **Both-context verification + docker image rebuild** — run the fixed build
   on the host AND inside the docker builder (the patched in-process postbuild
   path), confirm the deployment card's image still yields a styled SPA with
   the consistent set, and note in the card (done-so-far) whether the patch's
   in-process path was ever implicated. Verification: image rebuild + the same
   mechanical check run against the image's build output + manual smoke of the
   served SPA. If the patch is implicated instead, STOP and record the
   reconsideration on the deployment card rather than proceeding.

## Verification

- Profile: manual-observable for the served-SPA result (fidelity of "page is
  styled" has no practical automated substitute here — no CI, no visual
  harness), PLUS mechanical-assertion for the correctness claim: the strongest
  practical seam is a small check that parses `build/index.html`'s
  `/_app/immutable/**` references and asserts each exists in the emitted
  asset tree — cheap, deterministic, and it names the exact missing file on
  failure.
- Evidence: (a) today's clean build reproduces the exact mismatch
  (`_layout.ZFZDvDs4.css` referenced, only `0.ZFZDvDs4.css` /
  `2.QE5ZuEV4.css` emitted) — captured facts, not inferred; (b) the new check
  fails before the fix and passes after; (c) the same check run against the
  docker image's build output after the fix.
- Rationale: the honest minimum is the reference-resolves invariant — it
  captures the bug's whole essence (a dangling internal reference) without
  pretending this repo can CI-gate visual output; the styled page itself stays
  a manual observation, which is the accepted posture in both existing cards
  (no CI, format/lint tooling inoperative).
