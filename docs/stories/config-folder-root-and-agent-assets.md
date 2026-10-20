# CONFIG_ROOT names the config folder; prompts + skills mount from `data/config`

- Status: Done

## Outcome

`CONFIG_ROOT` names the **config folder** (`data/config`), and every conf-relative answer derives
from it: the layer root = `CONFIG_ROOT/kpis`, the conf file = `CONFIG_ROOT/conf.yaml`, and the
agent-asset locations (prompts, skills) get their OWN env keys (`PROMPTS_PATH`, `SKILLS_PATH`)
defaulting to the in-repo tracked trees — which are restored as the always-available fallback.
`ConfigLoader` stays scoped to conf + the KPI layer ONLY (it never reads prompts/skills content);
agents read their prompts, domains read their layer. The orchestrator gains its own
`orchestrating/` skill group for the first time (parallel to `analysis/` → domain subagents and
`reporting/` → redactor). One env value, one conf file, one mounted tree in prod; a fresh clone
that never populated `data/config/prompts|skills` still boots from the in-repo fallbacks.

Non-goals: no rewrite of `packages/config`'s layer-layout contract (`domains/` and `kpis/` beside
the layer root); no bundle-time mechanism (server is never bundled); subagent→orchestrator skill
inheritance stays nonexistent; resolver behavior stays fs-free.

## Scenarios

- Given `CONFIG_ROOT=../../data/config`, when any entry boots, then the layer resolves at
  `CONFIG_ROOT/kpis` and conf at `CONFIG_ROOT/conf.yaml`, named in the boot's root line — the
  user's single-key mental model, with the layer derived, never hardcoded as `/kpis` inside the
  package.
- Given a loader constructed as `new ConfigLoader(layerRoot, confRootOther)` with conf seated in
  `confRootOther`, when conf is exercised, then `getConf()`, `get().conf`, the `writeDomains`
  memo refresh, and the staged `write()` conf all read `confRootOther` — a conf geometry wrong is
  a test FAILURE now, not a production-only memo poisoning.
- Given a stale layout (an old layer root L = conf.yaml + `domains/` + `kpis/` sitting DIRECTLY
  inside the config folder, its `kpis/` POPULATED with ~27 loose KPI yaml), when boot runs, then
  it FAILS naming the migration and its fix BEFORE any mkdir — instead of proceeding into a
  silent cold-start regen of a full layer beside/over the ignored real one (the failure class
  the package doc warns about). The stale `kpis/` being the derived root itself is part of the
  trigger's falsifiability.
- Given the ~139 config + kpi-generator package tests constructing `new ConfigLoader(path)`, when
  they run, then conf reads from that same path (the 2nd param defaults to the 1st) — they stay
  green untouched, and G3's one-`new ConfigLoader` gate holds.
- Given mounted `PROMPTS_PATH` with the three `.md` files present, when a prompt function is
  called, then the templates come from the mount; given it absent (fresh clone), then the static
  in-repo imports serve — and BOTH cases are provable in one test file, because the read is
  per-call and uncached.
- Given `SKILLS_PATH` set to the mounted tree, when the runtime builds, then agents read the
  mounted skills; given it unset, the in-repo default serves; given either missing on disk, the
  construction-time warn continues skill-less (existing tolerance, unchanged).
- Given a boot, then the orchestrator's system prompt carries the `/orchestrating/` sources
  against its mounted skills backend, domain subagents still carry `/analysis/`, the redactor
  `/reporting/` — and subagents inherit nothing from the orchestrator's mount.
- Given the resolver, then its exported shape re-pins EXACTLY — ten fields at slice 1 (the former
  nine plus the conf-location field; `configRoot` stays LOCAL), eleven after slice 2 (which adds
  `prompts`) — WITHOUT touching the fs (pure `join` derivation), and G1's no-`import.meta.` ban
  holds — prompt-file reads take the resolver-resolved path, never `import.meta`.

## Constraints

- `ConfigLoader` reads conf at FOUR internal sites — `getConf`, `readConfig`,
  `writeDomains`'s **:514 memo refresh** (NOT its layout validation at
  :493-504, which reads `readDomains` only and no conf), and `write`'s staged path: the
  :588 conf copy into the staging root is the back-compat path for the defaulted param, and the
  staged `readConfig(stagingRoot)` at :405 must read the LIVE confRoot's conf (the staged replica
  carries it via that copy when confRoot===configPath, and via the live read when they differ).
  The memo refresh threads confRoot or every later `get()` returns null conf — which
  surfaces at `boot.ts:461` → `main.ts:113-122` → `roleModel` throw: a boot crash AFTER a
  successful regen. All four sites are now test-covered.
- `Config.conf` is load-bearing app-side (`main.ts` → reportsDir, plotsDir, all three chat models
  via `roleModel`, which throws on null) — the conf mechanism must serve every read site.
- The resolver touches NO filesystem (`resolve-paths.test.ts` pins it) — derivation is pure
  `join`; the configured-verbatim contract (no resolve, no guard) is unchanged.
- Content is read by who needs it: the package never reads prompts/skills; the resolver never
  reads them either — only paths. `existsSync` lives consumer-side (prompts-binding, agent-runtime).
- Prompts mechanism is PINNED: the three binding exports (`orchestratorPrompt`, `subagentPrompt`,
  `reportWriterPrompt`) take an OPTIONAL trailing `promptsDir?: string`; per-call, UNCACHED — when
  the dir is present, `readFileSync` the three files from it; when absent or unset, the static
  imports serve. Per-call is DICTATED by the verification case (a module-load-time read would
  cache the choice and make static-vs-mounted untestable in one file); a module-level setter is
  REJECTED (module state + the global-reset ban). Old call sites with no dir keep working.
- Deriving prompts/skills unconditionally from `configRoot` would delete the fallback (configRoot
  is always set — the layer needs it), hence the separate env keys with in-repo defaults.
- The orchestrator's deepagents seam is the SOURCES convention, not the fs path:
  `skills: ORCHESTRATOR_SKILL_SOURCES` (like the existing `DOMAIN_SKILL_SOURCES=["/analysis/"]`
  shape), and only when the seam is present — `deps.skills` is an absolute FS root, NOT a valid
  value for the option (sources are relative to the backend's root; an absolute path lands
  outside the virtualMode composite and silently yields an empty block).
- deepagents 1.15.1: top-level `skills` mounts for the orchestrator and subagents do not inherit.
- Stale-config migration guard — collision-aware trigger, placed PRE-mkdir beside the conf
  guard (before `boot.ts:397`'s mkdirSync, so a fresh install with the derived root absent and
  no stray `domains/` never trips it). Acknowledge the conflation OVERTLY: in the canonical
  stale layout the derived root `join(configRoot,"kpis")` IS the old `kpis/` directory — the
  two roles share one path — so "empty" must NOT be the trigger's load-bearing conjunct. The
  guard instead fires on two collision-free clauses (hard fail naming the migration + the fix):
  (a) `domains/` exists DIRECTLY inside the config folder (never valid in the new layout — no
  fresh-install false positive); (b) loose `*.yaml` files sit directly in the derived root (an
  old kpis dir mistaken for a layer root). If a conjunct is ever phrased as emptiness, it is
  defined ONLY as the both-empty layer predicate (the derived root carries no `domains/` and no
  `kpis/` SUBDIRECTORY content). The conf guard's fail-loudly posture, applied to layout.
- The orchestrator's fallback integrity: `orchestrating/` is authored in BOTH trees — the
  in-repo fallback (`apps/server/src/agents/skills/orchestrating/`, which the skills-wiring
  harness at :34/:64 mounts) AND the mounted instance (`data/config/skills/orchestrating/`) —
  matching how `analysis/` and `reporting/` exist in both after slice 0's restore + the user's
  data-copy; the Outcome's fresh-clone fallback claim then holds for the new group too.
- The prompts static imports Require the `prompts.d.ts` `*.md` shim (it stays); the mounted read
  supplements the substitution-only contract of the binding header (data, never wording).
- `data/config/{conf.yaml,prompts/,skills/}` needs NO ignore change (already unignored); the
  staged conf.yaml rename (`RD`) is byte-identical to the untracked `data/config/conf.yaml`.

## Delivery slices

1. **Slice 0 — restore-first, then the commit boundary.** RESTORE the deleted in-repo fallbacks
   FIRST (`git restore apps/server/src/agents/prompts apps/server/src/agents/skills` incl.
   `prompts.d.ts`) — `git diff HEAD` then collapses from 72 to 61 files (13 deletions, of which
   11 are THIS card's unstaged fallback deletes). THEN stage an EXPLICIT pathset — the prior
   data-root card's own files (layer renames already staged, `.gitignore` rules,
   compose/Dockerfile/dockerignore, env files, `boot.test.ts`/`resolve-paths.test.ts`,
   package scripts, docs) — AND `git add docs/stories/data-root-one-mount.md` (untracked, not in
   the 61). Anything half-started toward THIS card stays out. The untracked
   `data/config/{conf.yaml,prompts/,skills/}` stay on disk, git-reconciled BY TARGET SLICE —
   slice 1 owns conf (+ the `RD` deletion side), slice 2 owns prompts/ (parallel to its skills
   add) — NOT by slice 0.
   — verification: `git log` shows the prior card alone; `bun --filter=server run test` runs the
   agent suites (module resolution restored) and the root `bun run test` is green.
2. **Slice 1 — the conf mechanism (package contract append + its own test).**
   `ConfigLoader(configPath, confRoot = configPath)`: conf reads at the four sites go against
   `join(confRoot, CONF_FILE)`; the layer layout (domains/kpis, staging, backup) stays on
   `configPath`; the :405 staged read threads the LIVE confRoot; the :514 memo refresh threads
   confRoot. Resolver: internal `configRoot` = `CONFIG_ROOT` env ?? `join(base,"config")`;
   exported `root` = `join(configRoot,"kpis")` and `confRoot` = `configRoot` (ONE exported
   conf-location name; `configRoot` is a local — no consumer, not pinned); `prompts`/`skills`
   fields land in slice 2, not here. App: `main.ts` constructs
   `new ConfigLoader(paths.root, paths.confRoot)` (still ONE site, G3 green);
   `import-docs-data.ts:50` → `readConf(paths.confRoot)` (no suite exists for `src/scripts/` —
   covered honestly by the slice-1 confRoot test's pattern + the root offline run, NOT by a
   nonexistent suite). `.env`/`.env-deploy`/`.example_env` → `CONFIG_ROOT=../../data/config`.
   **Git reconciliation — THIS slice owns it** (CONFIG_ROOT's meaning changes here):
   `git add data/config/conf.yaml` AND stage the removal of the intermediate
   `data/config/kpis/conf.yaml` (`git add data/config/kpis/conf.yaml` — the worktree file is
   already absent, so this stages the intermediate's removal; `git rm --cached
   data/config/kpis/conf.yaml` is the equivalent. This spelling is correct regardless of
   whether slice 0 has already committed the staged rename; the tempting
   `git add apps/server/config/kpis/...` form is FATAL — the old path is already
   staged-deleted and absent from the worktree, exit 128, no-op). The index then records conf
   ONLY at the config folder and nothing under `kpis/`. Shipping the staged `kpis/conf.yaml`
   add as-is would (1) leave every clean install without a conf at the config folder, and
   (2) trip THIS slice's own migration guard clause (b) — loose yaml directly in the derived
   root.
   **The new confRoot test** (in `packages/config`, this slice's load-bearing add):
   `new ConfigLoader(layerRoot, confRoot)` with conf compared elsewhere, covering `getConf()`,
   `get().conf`, `writeDomains()` → memo-refresh conf, `write()` → staged conf — the seam a
   one-arg suite cannot exercise. **The migration guard** (app-side, in `boot.ts`, PRE-mkdir
   beside the conf guard — before :397's `mkdirSync`): fires when `<CONFIG_ROOT>/domains/`
   exists DIRECTLY (clause a) or when loose `*.yaml` files sit DIRECTLY in the derived
   `<CONFIG_ROOT>/kpis` (clause b) — NO "empty" conjunct (should an emptiness clause ever be
   phrased, it means ONLY the both-empty layer predicate: no `domains/` and no `kpis/`
   subdirectory content in the derived root). Hard fail naming the migration + fix; its own
   boot test authors BOTH canonical stale geometries with the stale `kpis/` POPULATED with
   loose KPI yaml (the real layout, not an empty dir) plus a fresh-install case proving neither
   clause trips (derived root absent, no stray `domains/`); a `pathsFor`-style harness authors
   conf in a SEPARATE confRoot, which exercises the guard's wording for real.
   `boot.test.ts` guard messages name the conf
   location; the tracked-catalogue case's comment stops claiming conf sits beside
   `domains/`; resolve-paths tests re-pin the exact exported shape (ten fields at slice 1) and
   the no-fs contract.
   — verification: `bun run test` from root green incl. the new confRoot≠configPath test, the
   migration-guard test, the re-pinned resolver/guard/shape cases, and the untouched defaulted
   suites, all offline; AND the git freshness pin
   `git ls-files data/config | grep conf.yaml` → exactly `data/config/conf.yaml`, nothing under
   `kpis/` (the same class of pin the skills row gives).
3. **Slice 2 — prompts + skills env-mount (fallback preserved).** Resolver: `skills` becomes
   env-overridable (`SKILLS_PATH` ?? `join(base,"src","agents","skills")`), new `prompts` field
   (`PROMPTS_PATH` ?? `join(base,"src","agents","prompts")`); the shape test re-pins both.
   `main.ts` threads both into the runtime deps — AND through the three consumer hops the map
   names (agent-runtime `:258`, domain-subagents `:163`, redactor `:64` each building their own
   systemPrompt): the optional trailing `promptsDir` param on the three binding exports ripples
   into exactly three call sites (dep threading through the existing deps objects, no new
   module state). `prompts-binding` reads per-call/uncached (the pinned mechanism).
   `prompts-binding.test.ts:37-42`'s four-file pin stays green; the same file adds the
   mounted-override case (temp dir) AND the fallback case. **Git reconciliation — THIS slice
   owns it, parallel to the skills add:** `git add data/config/prompts/` (`PROMPTS_PATH` lands
   in env this slice; skipping the add would leave the mount silently inactive in prod, masked
   by the static fallback — the locked "tracked" decision half-delivered). `skills-wiring.test.ts:242`'s
   tracked-cleanliness pin repoints at `data/config/skills` (after `git add`), and the
   restore-fixed `src/agents` pins stay green. Env files add
   `SKILLS_PATH`/`PROMPTS_PATH` = `../../data/config/…` (prod too — the bind mount carries it).
   — verification: `bun run test` green incl. the per-call mounted-override + fallback pair in
   one file; the prompts freshness pin `git ls-files data/config/prompts | head -1` → the three
   `.md` files tracked (none silently untracked); manual `bun run dev` shows prompts/skills
   resolved from `data/config`.
4. **Slice 3 — the orchestrator's `orchestrating/` group + docs.** New
   `ORCHESTRATOR_SKILL_SOURCES=["/orchestrating/"]` convention; the orchestrator's top-level
   deepagents option is `skills: ORCHESTRATOR_SKILL_SOURCES` when the seam is present (mounted
   or fallback root qualify via the backend mount — replace the current unconditional "no
   skills here"); the flipped `skills-wiring.test.ts:92` pin asserts the orchestrator's block
   appears while subagents' pins still hold. Author `orchestrating/` in BOTH trees — the
   in-repo fallback `apps/server/src/agents/skills/orchestrating/…` (tracked; this is the tree
   the flipped pin's harness mounts at :34/:64, so an empty fallback group would leave the pin
   red) AND the mounted instance `data/config/skills/orchestrating/…` — mirroring how
   `analysis/` and `reporting/` exist in both after slice 0's restore + the user's data copy.
   Docs sweep: AGENTS.md, READMEs,
   PROJECT/CONTEXT, postscript on the data-root card; state the cwd constraint
   (cwd=`apps/server` dev / `/app/apps/server` prod; a repo-root run resolves `../../data` two
   levels above the repo) and that boot's root line is the catch mechanism, plus the
   stale-config migration failure mode and its named recovery.
   — verification: `bun run test` green (flipped + held pins); grep sweep clean; manual boot
   shows the orchestrator block and the wrong-cwd catch.

## Verification

- Profile: local-real — offline `bun run test` from the root after EVERY slice (slice 0+ must
  leave the tree bootable and the run green); manual-observable only for the dev boot lines.
- Evidence: slice 0's is `git log` (one commit = the prior card) plus restored module resolution;
  slice 1's is the new confRoot≠configPath loader test (conf geometry wrong = red) + the
  migration-guard test + re-pinned resolver/guard cases; slice 2's is the per-call
  mounted-override vs static-baseline pair in one file; slice 3's is the flipped orchestrator
  pin with `/analysis/` + `/reporting/` still holding. Gate stability everywhere: G1 (no
  `import.meta.` in prod), G3 (one `new ConfigLoader`), the resolver no-fs pin, and the exact
  exported shape (ten fields at slice 1, eleven after slice 2 — `prompts` is slice 2's
  addition).
- Rationale: every seam here is already test-pinned offline (config suites over committed
  fixtures, resolver pure-function pins, agent suites over scripted fakes), and the two NEW
  failure modes the change introduces (conf geometry, stale layout) get their own offline tests
  in slice 1 — the conf-poisoning case is otherwise production-only. The mounted tree is
  exercised through env values pointed at `data/config`, the same keys prod uses. The
  Chroma-dependent integration suite self-skips.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| What CONFIG_ROOT means + derivations | `apps/server/src/resolve-paths.ts` | internal `configRoot` (`CONFIG_ROOT` env ?? `join(base,"config")`); exported `root = join(configRoot,"kpis")`, `confRoot = configRoot` (ONE exported conf-location name); `SKILLS_PATH`/`PROMPTS_PATH` ?? in-repo defaults | env only — NO fs | re-pinned exact exported shape (ten at slice 1, eleven after slice 2) incl. the no-fs contract |
| Conf-vs-layer scoping inside the package | `packages/config` `ConfigLoader` | `constructor(configPath, confRoot = configPath)`; conf at `join(confRoot, CONF_FILE)` at getConf, readConfig, the `writeDomains` :514 memo refresh, and the `write` staged path (:588 copy = back-compat when equal, :405 staged read = live when different); layer layout/staging/backup on `configPath` | schema, fs | NEW slice-1 confRoot≠configPath test (all four sites) + defaulted suites stay green |
| The stale-layout migration guard | `boot.ts` (beside the conf guard, PRE-mkdir) | fires when `<CONFIG_ROOT>/domains/` exists DIRECTLY or loose `*.yaml` sit directly in the derived root — NO "empty" conjunct; hard fail naming migration + fix | resolver, fs | NEW slice-1 boot test authoring both stale geometries (stale `kpis/` POPULATED with loose yaml) + a fresh-install case + a separate-confRoot harness |
| The ONE composition | `apps/server/src/main.ts` | `new ConfigLoader(paths.root, paths.confRoot)`; threads `prompts`/`skills` into runtime deps en route to the three consumers | resolver, ConfigLoader | G3 occurrence count; guard naming the conf location |
| Prompts path → content | `prompts-binding.ts` via its three consumers | optional trailing `promptsDir?` on `orchestratorPrompt`/`subagentPrompt`/`reportWriterPrompt`; per-call UNcached read when the dir exists, static imports otherwise; path injected by the deps chain, never `import.meta` | resolver path, fs | prompts-binding tests: four-file pin + per-call mounted-override AND fallback in one file |
| Prompts consumer hops | `agent-runtime.ts:258`, `domain-subagents.ts:163`, `redactor.ts:64` | pass the deps-threaded `promptsDir` to their binding call | deps, prompts-binding | agent suites' prompt-fidelity pins still hold |
| Skills mounting + inheritance policy | `agent-runtime.ts` | deps.skills root (mounted or fallback; missing → one warn, continue); orchestrator top-level `skills: ORCHESTRATOR_SKILL_SOURCES` (RELATIVE sources against the backend root, never the absolute `deps.skills` value) when the seam is present; DOMAIN/REDATOR sources unchanged | deepagents 1.15.1 `skills` | skills-wiring: flipped orchestrator pin, held subagent pins, tracked-cleanliness pin repointed |
| Aux conf reads outside boot | `src/scripts/import-docs-data.ts` | `readConf(paths.confRoot)` | resolver, readConf | root offline run; NO dedicated suite exists today (src/scripts/ untested) — covered via the slice-1 confRoot test pattern, not a phantom suite |
| Deliberately NOT changed | `packages/config` layer-layout contract; resolver verbatim/no-fs; `docker-compose.yml`; the subagent skill mounts; deepagents inheritance model; module state in prompts-binding | — | — | existing pins stay green |

### Illustrative shape

```ts
// packages/config — the append-only contract change
constructor(configPath: string, confRoot: string = configPath);
// conf: readConfFile(join(confRoot, CONF_FILE)) — getConf, readConfig,
// the writeDomains :514 memo refresh, and write()'s staged path ALL go through it.
// The :405 staged read reads the LIVE confRoot; the :588 copy covers the defaulted case.

// apps/server/src/resolve-paths.ts — derivation only (no fs); configRoot is LOCAL:
const configRoot = configured(env, "CONFIG_ROOT") ?? join(base, "config");
return {
	root: join(configRoot, "kpis"),
	confRoot: configRoot,              // the ONE exported conf-location answer
	prompts: configured(env, "PROMPTS_PATH") ?? join(base, "src", "agents", "prompts"),
	skills:  configured(env, "SKILLS_PATH")  ?? join(base, "src", "agents", "skills"),
	// …the other SEVEN members unchanged
};
```

```ts
// prompts-binding.ts — per-call, uncached; data, never wording
export function orchestratorPrompt(domains: DomainDefinition[], promptsDir?: string): string;
// promptsDir present → readFileSync(join(promptsDir, "orchestrator.md"));
// absent → the static import. Same shape on subagentPrompt / reportWriterPrompt.
```

```ts
// agent-runtime.ts — the orchestrator's seam: SOURCES convention, not a path
const ORCHESTRATOR_SKILL_SOURCES = ["/orchestrating/"];
// top-level option (only when the seam is wired): skills: ORCHESTRATOR_SKILL_SOURCES
// — deps.skills is the backend's root (absolute); sources are relative to it.
```

### Design constraints

- Coordination hidden from callers: the app sees ONE key for the config tree (`CONFIG_ROOT`) and
  derives layer/conf/assets from it; the package sees ONE extra optional param that defaults to
  the old behavior, so its 139 tests and G3 never notice.
- Responsibilities deliberately separated: path derivation (resolver, fs-free) vs conf
  reading (package, 4 sites) vs prompt content reading (binding, per-call) vs skills mounting
  (runtime) — four owners, each changing for a different reason.
- Public surface justified by: `confRoot` earns its param by a real layout need (conf.yaml above
  the layer); `PROMPTS_PATH`/`SKILLS_PATH` earn their keys by the fallback requirement
  (configRoot is always set, so deriving from it would kill the fallback). Nothing earns a
  second exported conf name — `configRoot` stays local.
- Existing capabilities evaluated: deepagents 1.15.1 top-level `skills` + no-inheritance
  (mounting mechanism), `with { type: "text" }` static text imports (fallback baseline), Bun's
  cwd env loading (unchanged), existing `existsSync`-warn tolerance (skills).

### Alternatives considered

- Conf location: (A) optional `confRoot` param defaulting to `configPath` vs (B) rewrite the
  package contract so conf.yaml leaves the layout and the app reads it separately: (B) breaks
  the four internal read sites + the staged-replica copy + ~139 tests, and an app-side second
  reader is G3-red. (A) costs one defaulted param and preserves the layout contract verbatim.
  — Decision: (A), with the user's single-key semantics carried by the resolver, not the
  package — AND the param earns a dedicated confRoot≠configPath test (conf seated elsewhere,
  all four read sites asserted), because the one-arg suites cannot fail for this failure mode.
- CONFIG_ROOT derives prompts/skills vs separate env keys: deriving unconditionally deletes the
  fallback (configRoot is always set — the layer needs it), which contradicts the locked
  fallback requirement. — Decision: separate `SKILLS_PATH`/`PROMPTS_PATH` keys with in-repo
  defaults; the `.env` sets both to the mounted tree.
- Prompts loading: always-fs read vs static-import baseline + fs-read-when-mounted; and
  module-load-time caching vs per-call reads: always-fs would fail a fresh clone with no
  `data/config/prompts` and re-pin four static tests; import-time happens ONCE, caching the
  choice and making static-vs-mounted untestable in one file. Per-call uncached reads make the
  paired case trivial and keep the binding's substitution-only contract (data, never wording).
  — Decision: static baseline + per-call consumer-side read; a module-level setter was
  weighed and rejected (module state against the global-reset ban, plus call-order
  sensitivity in tests).
- Prompts plumbing: optional trailing param on the three functions (three consumer call sites,
  threaded through existing deps) vs a module-level setter or resolver-free `import.meta`
  derivation: the setter is module state (rejected above); `import.meta` is G1-banned; the
  param is explicit but limited to three call sites whose deps objects already flow from
  `main.ts`. — Decision: the param.
