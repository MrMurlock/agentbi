# S5 — The agent runtime gains a skills seam: the tracked skills tree, one read-only `FilesystemBackend`, and analysis skills on the domain subagents

- Status: Done (03dc153)
- Series: RAG & agent finishing (slices 1–7; this card covers slice 5 only)
- Depends on: S4 (committed 0dfe785 — the seven-tool domain subagent surface, keyed `toolByName`, the
  `subagent.md` line). Spec source: `apps/server/README.md:86-100` (the `## Skills` tree, user-authored,
  UNCOMMITTED — treat as the north star; commit it in this slice's same commit). Content source: the
  5 untracked flat `.md` files in `apps/server/src/agents/skills/`.

## Outcome

The 5 skills become **tracked content in the deepagents loader's convention**
(`src/agents/skills/analysis/<name>/SKILL.md` ×2, `src/agents/skills/reporting/<name>/SKILL.md` ×3,
Spanish bodies kept) and the runtime **mounts them read-only on disk**: `createAgentRuntime` accepts an
optional skills root (one path string), resolves `FilesystemBackend({rootDir: skillsDir,
virtualMode: true})` + a deny-write permission (which also denies **delete**), and hands the analysis
group to every domain subagent (`SubAgent.skills: ["/analysis/"]` — README: they "usan bi-analysis",
"pueden usar decision-support"). `undefined` wiring = today's graph byte-for-byte (no SkillsMiddleware).
The model sees the `## Skills System` block (name + description = the existing Spanish activation
criteria) and reads the full body at run time through `read_file`. A missing skills root is **not**
silent: the wiring checks existence at construction and emits one console.warn naming the path
(process-level stderr, before the REPL — verified nothing pins construction-time silence in the boot
tests). The reporting group ships as content but is consumed by nobody — the **redactor subagent is
S6's birth**, not a S5 stub. Non-goals: no new tools (the orchestrator/subagents already own the
builtin filesystem tools from the backend switch), no orchestrator skills, no
`write_report`/report-writer prompt/conf work (S6), no AGENTS.md pass (S7).

## Scenarios

- Given the wired runtime with the real tracked skills dir, when a subagent's first model call is
  recorded, then its system message contains `## Skills System`, the two skill names, and their
  backend-relative paths (`/analysis/bi-analysis/SKILL.md`); conversely when the harness runs with
  `skills` unset, then no recorded system message contains `## Skills System` (the default-off path).
- Given the domain subagent specs, when enumerated, then each carries `skills: ["/analysis/"]`
  alongside its pinned S4 seven-tool surface; the orchestrator spec carries none.
- Given a question that reads like a bi-analysis task (`--ask` live), when a domain subagent answers,
  then it activates the skill by reading `/analysis/<name>/SKILL.md` via the builtin `read_file` —
  progressive disclosure, not a prompt-stuffed body.
- Given a `write_file`/`edit_file` attempt anywhere, when the middleware-built tool evaluates its
  permission, then it returns exactly `Error: permission denied for write on <canonical-path>` —
  NO parenthetical (verified dist 2437-2446: `checkPermission` returns the bare
  `permission denied for ${operation} on ${canonical}`; the `(matches deny rule(s))` suffix exists
  ONLY on delete) — for the deny rule `{operations:["write"], paths:["/**"], mode:"deny"}`.
- Given a `delete` attempt anywhere, when the delete tool evaluates, then it is **DENIED by the same
  deny-write rule** in the PARENTHETICAL form only it emits — verified dist:
  `createDeleteTool` consults `findDeleteDenyPatterns(permissions)`
  (langsmith--RbtjNdQ.js:2923-2924) and returns `Error: permission denied for write on <path>
  (matches deny rule(s): /**)` (the matched pattern is the rule's literal path — with `paths:
  ["/**"]`, the join puts the bare `/**` there) — deleting skills is write-class, NOT a residual gap.
- Given any path outside the skills tree (`../../config/kpis/conf.yaml`, `~/.env`), when a builtin
  filesystem tool targets it, then `virtualMode` containment rejects it — the backend root IS the
  skills tree.
- Given a missing skills dir at CONSTRUCTION, when `createAgentRuntime` wires skills, then it emits
  ONE console.warn naming the resolved path and proceeds wired. The layers below never warn: the
  Backend's `ls` swallows all errors into `{files: []}` (src-YqBMARBL.js:684) and
  `listSkillsFromBackend` returns `[]` silently for a missing dir. The still-mounted middleware then
  injects the empty-list block `(No skills available yet. You can create skills in `/analysis/`)` —
  which invites the model to create files in a write-denied tree; **accepted and recorded** as a
  poisoned-incentive oddity (the deny answers it; see Risks).
- Given `execute` (the shell tool), when any agent uses it on this backend, then it is unavailable —
  a plain `FilesystemBackend` is not a `SandboxBackendProtocol` (verified dist gate).

## Constraints

- **Layout — loader convention, groups-as-sources, same-commit delete.**
  `apps/server/src/agents/skills/<group>/<skill-name>/SKILL.md`, groups `analysis` (bi-analysis,
  decision-support) and `reporting` (the 3 reporte-*). The base dir stays where user content already
  sits (sibling of `prompts/` — the agents-layer tracked-content precedent; `src/skills` has nothing
  in it). Each group dir is ONE source (a parent-dir source: every subdir holding SKILL.md loads);
  never list the 5 skill dirs as direct sources. All 5 files tracked in git; the flat `.md` files and
  the restructure commit together with the README `## Skills` tree.
- **Frontmatter — one mechanical rewrite, no content edits.** `descripcion:` → `description:`
  (loader-REQUIRED; missing it skips the skill). `version`, `idioma`, `entradas`, `salidas` stay
  TOP-LEVEL: the parser tolerates unknown keys (skips only on missing name/description, verified
  dist 5359); `metadata` nesting is not an option — `entradas`/`salidas` are arrays and `metadata`
  is a string map. `description` values = the current Spanish activation paragraphs verbatim, all
  ≪1024 chars (verified: longest ≈330). Name `bi-analysis` etc. matches the parent dir per spec.
- **Backend — one instance, confined, deny-write (which IS deny-delete); the posture change is
  INTENTIONAL and stated.** `backend: new FilesystemBackend({rootDir: skillsRoot, virtualMode: true})`
  serves SkillsMiddleware AND the builtin filesystem tools (`ls, read_file, write_file, edit_file,
  delete, glob, grep, execute`) that createDeepAgent installs on the orchestrator AND every subagent.
  Today's default is `StateBackend` (files in checkpointed state); switching to FilesystemBackend
  changes ls/read/write semantics for all agents — verified no prompt instructs file use (grep over
  `agents/prompts/*`) and no test pins `files` state; agents gain read access to their skills and
  nothing else on disk (that is the point of `virtualMode: true` — legacy mode would allow absolute
  paths ANYWHERE). Safety floor, three layers: (1) `virtualMode: true` containment (lexical +
  real-path, verified); (2) `permissions: [{operations:["write"], paths:["/**"], mode:"deny"}]` —
  VERIFY-DONE: type is `{operations: readonly ("read"|"write")[], paths: string[], mode?:
  "allow"|"deny"}`, first-match-wins, subagents inherit unless they declare their own, and the rule
  governs `ls/read_file/glob/grep` ("read"), `write_file/edit_file` ("write" — bare message, no
  parenthetical, via `checkPermission`) AND **`delete`** — `createDeleteTool` consults
  `findDeleteDenyPatterns(permissions)` (dist 2923-2924, parenthetical message), so a deny-write rule
  denies deletions under any tree (an earlier draft wrongly recorded delete as ungoverned —
  corrected here); (3) `execute` disappears
  (non-sandbox backend). Setting any permission with a sandbox backend throws — ours is not; clean.
- **Threading — resolvePaths owns the location, main injects a root string, the runtime owns the
  group convention.** `resolve-paths.ts` gains a sixth answer: `skills` (derived
  `join(base, "src", "agents", "skills")` — NO env override: like `prompts/`, tracked repo content
  isn't operator-variable; the env-taken-verbatim entries stay untouched). `AgentRuntimeDeps` gains
  `skills?: string` — **the root path ONLY**; the deepagents-relative group convention (`/analysis/`
  for domain subagents) is the runtime's own constant, never main's payload (S6's redactor will add
  its own group at birth — a runtime slot then, not a new main-side shape). The runtime passes
  `["/analysis/"]` into `buildDomainSubagentSpecs` (new optional param → `SubAgent.skills`). No
  `import.meta` anywhere (G1). Custom subagents don't inherit orchestrator skills (verified) —
  explicit `skills` on the spec is required, and the same instance's backend is theirs (verified).
- **Assignment — doers only, per the README tree.** Domain subagents → `["/analysis/"]`.
  Orchestrator → NO skills (it delegates; the skills are procedures for the doers). Reporting group →
  consumed by S6's redactor; S5 ships the content so the README tree stays the north star.
- **The redactor is S6's, not a S5 stub.** A skills seam for EXISTING agents is one responsibility;
  birthing a NEW agent (model wiring, name, description, delegation routing, S6's write surface) is
  another. A stub would carry no skill list today ([reporting] sources change nothing measurable) —
  its only observable S5 artifact would be a spec field nobody reads. Series plan's "stub" line is
  revised here; S6 completes the README tree's redactor branch (prompt + conf + write_report).
- **Missing skills dir — an explicit construction-time warn, then wired-anyway.** The loader can
  never be the tripwire (verified: `FilesystemBackend.ls` swallows all errors into `{files: []}`
  (src-YqBMARBL.js:684) and `listSkillsFromBackend` returns `[]` silently for a missing group dir —
  console.warn exists only for malformed frontmatter). So the runtime owns the check: one
  `existsSync(deps.skills)` in the wiring, ONE console.warn naming the resolved path, then continue
  wired (the empty-list `"No skills available yet…"` block still mounts; see the Scenario + Risks for
  the accepted oddity of its "create skills" invitation). Channel discipline: createAgentRuntime runs
  BEFORE the repl, and nothing in the boot/agent suites pins construction-time silence (verified:
  no console/warn/log capture there); a warn is process-level stderr, invisible to the REPL io fakes,
  so the repl stdout purity pins are untouched. Hard-failing the boot is still rejected — a
  repairable git-tracked tree is not an outage.
- **Gates.** No test reaches `src/main.ts` (G2); no second `new ConfigLoader` and no `publish` site
  (G3); no global reset (G4). No new dependency (`FilesystemBackend` is deepagents' node-only export).

## Delivery slices

1. **This card IS series slice 5**, in two steps:
   - a. **The content** — restructure to groups/SKILL.md, the `description` rewrite, tracking + delete,
     README `## Skills` tree committed; verification: `git ls-files` shows the 5 SKILL.md files, no
     flat `.md` remains, `bun --filter=server run test` still green (no code reads the dir yet).
   - b. **The seam** — `resolve-paths.ts` field + its ENUMERATED TEST/DOC UPDATES (below), deps +
     optional `skills: string`, backend + deny-write + sources + existsSync warn in
     `createAgentRuntime`; verification: the new wiring suite green offline, root `bun run test`
     4/4, `check-types` unchanged-early-abort. **The resolver's literal pins are delivery work, not
     bystanders** — making `skills` REGULAR (always present, like `root`) breaks three pinned sites
     and one doc, all updated in the same commit:
     `src/__tests__/resolve-paths.test.ts` gains `skills: join(BASE, "src", "agents", "skills")` at
     BOTH full-object `toEqual` sites (:31-38, :97-109) and its header's "one statement of five
     locations" (:4-5) becomes six; `src/__tests__/boot.test.ts`'s `pathsFor()` literal (built at
     :71-73, used at :261 and :709) gains the field — a REQUIRED `skills` also type-fails that
     literal, and server check-types is otherwise masked by the root run's kpi-generator early abort,
     so run `bun --filter=server run check-types` explicitly; `src/resolve-paths.ts`'s "One function,
     five answers" doc-comment becomes six. Verified by sweep: these are the ONLY `ResolvedPaths`
     literals in `apps/server/src` (the `resolvePaths()` callers `main.ts`, `import-ops-data.ts`,
     `import-docs-data.ts` consume the object handed to them — no literal), and no
     data-access/agent-suite literal exists.
   - Observation for a+b: a is visible in git; b in the Skills System block + read_file behavior. Live
     `--ask` exercising an activated skill is operator-run opt-in (S4's honesty budget applies).

## Verification

- Profile: **local-real** (real tracked skills dir for the mount pins + a temp-copy skill tree for
  the destructive deny pins, real `FilesystemBackend` inside the offline scripted-fake runtime suite
  — no infra, no keys) plus **opt-in live** (`--ask` a bi-analysis-shaped question; the subagent's
  answer visibly follows the procedure; manual).
- Evidence: a new wiring suite in `src/agents/__tests__/` (a second describe in
  `agent-runtime.test.ts` or a sibling suite — implementer's choice, file layout unpinned):
  - `skills` unset → the runtime suites' existing pins stay green (the regression wall IS the
    existing suite; the RESOLVER/boot suites change by the enumerated literal updates of Delivery b
    — they are updated, not "untouched").
  - `skills` wired with the tracked dir → the recorded system messages (harness reads
    `messages.find(type === "system")?.content`, as it already does at :94/:129/:326) contain
    `## Skills System` + the two names + the two `/analysis/…/SKILL.md` paths; subagent specs carry
    `skills: ["/analysis/"]`; model-call counts and thread continuity unchanged; a missing-dir case
    (temp wiring root) → the construction warn fires (assert on a captured console.warn — nothing
    pins its silence) AND the wired run still completes with the empty-list block.
  - **Deny-write AND deny-delete, exercised through the MIDDLEWARE-built tools — never through the
    bare backend**: permissions live in the middleware's tools (`checkPermission` inside
    createWriteFileTool/createEditFileTool; `findDeleteDenyPatterns` inside createDeleteTool) —
    `FilesystemBackend`'s write() is permission-blind (its constructor takes only
    `{rootDir, virtualMode, maxFileSizeMb}`, verified), so a backend-only call would SUCCEED and may
    dirty the tracked tree. Two sanctioned forms, destructive tests only at a THROWAWAY rootDir (a
    temp copy of one skill dir — never the tracked tree): (i) an offline scripted runtime invoke in
    the harness's existing `ai(tool_calls)→tool→ai` melody, scripting a `write_file`/`delete` tool
    call, asserting the exact denied ToolMessage strings — write: `Error: permission denied for
    write on <canonical-path>` (bare); delete: `Error: permission denied for write on <path>
    (matches deny rule(s): /**)` (parenthetical, pattern = the rule's literal path); or (ii) `createFilesystemMiddleware` built directly (a
    verified dist export) with the same backend + rules, its tools invoked with a fake runtime —
    implementer's choice, (i) preferred as the closer-to-production seam. The tracked tree's
    `git status` cleanliness is the post-test assertion, not the test surface.
- Rationale: the seam's entire observable surface is the block in the system message and the spec
  fields — both deterministic offline; reading a skill file end-to-end is model behavior, witnessed
  live only.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| WHERE the skills live | `src/resolve-paths.ts` | sixth `ResolvedPaths` answer: `skills: join(base, "src", "agents", "skills")` (derived, no env key — tracked content) | `node:path` | the wiring suite reads `paths.skills` parity |
| The skills wiring | `createAgentRuntime` (agent-runtime.ts) | optional dep `skills?: string` (the root path ONLY); when present: `existsSync` warn + `FilesystemBackend({rootDir: skills, virtualMode: true})`, `permissions: [{operations:["write"], paths:["/**"], mode:"deny"}]` (denies write AND delete), orchestrator NO skills; absent: today's exact option bag | deepagents `createDeepAgent`, `node:fs` (existsSync) | new suite (mount + default-off + warn + deny string) |
| Which agents get skills | `createAgentRuntime` (owns the group constant) + optional param ON `buildDomainSubagentSpecs` | runtime-owned `"/analysis/"` passed as `SubAgent.skills` on every domain spec, appended AFTER the existing fields; backend is the same instance deepagents resolves for them (verified same-backend inheritance) | domain-subagents.ts | spec pin in the new suite |
| The content | `src/agents/skills/{analysis,reporting}/*/SKILL.md` | 5 dirs, group-parent sources `"/analysis/"`, `"/reporting/"`; frontmatter: `description` required + existing unknown keys tolerated; names match parent dirs | deepagents loader | tracked-file check + system-message names in the new suite |

### Illustrative shape

```ts
// resolve-paths.ts — sixth answer
skills: join(base, "src", "agents", "skills"), // derived, no env override

// agent-runtime.ts — the seam; deps.skills is the ROOT PATH ONLY. The group convention
// (`/analysis/`) is the runtime's OWN constant — main never names deepagents-relative paths.
const DOMAIN_SKILL_SOURCES = ["/analysis/"] as const; // S6's redactor adds its group here, later

const skillsOptions = deps.skills
	? {
			backend: new FilesystemBackend({ rootDir: deps.skills, virtualMode: true }),
			permissions: [{ operations: ["write"], paths: ["/**"], mode: "deny" }], // denies write AND delete
		}
	: {};
if (deps.skills && !existsSync(deps.skills)) {
	// The loader can NEVER warn for a missing dir (ls swallows; listSkillsFromBackend is silent).
	// One construction-time warn names the path; the ask keeps working, skill-less.
	console.warn(`Skills directory not found: ${deps.skills} (agents run without skills)`);
}
createDeepAgent({ model, subagents, systemPrompt, checkpointer, ...skillsOptions });
// and buildDomainSubagentSpecs gains an optional FIFTH POSITIONAL param (after the existing
// (configLoader, dataLayer, model, options: MakeKpiToolsOptions = {}) signature):
//   buildDomainSubagentSpecs(configLoader, dataLayer, model, toolOptions, skills?: readonly string[])
// — the runtime passes DOMAIN_SKILL_SOURCES there; each spec gains `skills` from it: a plain
// optional positional pass-through, not a group decision and not a new options interface.
```

### Design constraints

- Coordination hidden from callers: main resolves and injects ONE PATH (the skills root); the
  runtime owns backend + permissions shapes AND the group convention (deepagents-relative knowledge
  stays out of the composition, as S3 established).
- Deliberately separated: content (groups/frontmatter) vs seam (backend/permissions) vs assignment
  (who gets which group) — different change reasons.
- Existing capabilities evaluated: deepagents' own `SkillsMiddleware` + `FilesystemBackend`
  + permission gate are the stack's capabilities — used as-is, no loader reimplementation.
- The `files` state channel stays checkpointed-invisible under FilesystemBackend; nothing today
  reads it; if S6's report writer ever needs agent-authored files, that is a fresh decision.

### Alternatives considered

- **Keep flat `.md` + write our own skill-seam module**: rejected — reimplements the loader's
  scan/parse/progressive-disclosure and buys a second skills location for zero gain.
- **`src/skills/` as base**: rejected — agents-layer tracked content precedent is `prompts/`; a
  second "content home" at app-root splits the layer.
- **StateBackend + skills-as-state**: rejected outright — skills:[] against StateBackend silently
  loads NOTHING from disk (checked-verified); skills-in-state would demand a state population step
  no caller wants.
- **deny-read too** (`permissions` blocking "read" outside /analysis/**): not needed — virtualMode
  already confines the whole backend to the skills tree; a deny-read `paths:["/**"]` would break the
  Skills System's own read_file. Deny-write is the operative rule.
- **Orchestrator also carries `/analysis/`**: rejected — the orchestrator delegates; duplicating
  procedures in the delegator's prompt doubles context for reads it never performs.
- **Redactor stub in S5**: rejected (Constraints) — an unobservable spec field is not a slice.
- **Fail-loud on missing skills dir**: rejected — a content tree is repairable (`git checkout`), not
  an outage; boot-failure semantics are reserved for the empty-layer/conf guards.

## Risks

- **CROSS-SLICE DEPENDENCY (S6): subagent permissions are a FULL REPLACEMENT, not a merge**
  (d.ts:1641-1645). Every agent built in S5 inherits the deny-write rule — including S6's redactor.
  The hazard is silent: the day a spec declares ANY `permissions` array of its own (e.g. to allow a
  legitimate write), it LOSES the whole inherited rule set — write, edit and delete of the skills
  tree come back for that agent in the same edit. S6's `write_report` is planned as an app-owned
  tool (not an fs write), so the standing deny is correct for it; but S6 MUST (a) not grant any
  `permissions` on the redactor spec without re-stating the deny-write rule verbatim, and (b) know
  its inherited deny blocks fs write/edit/delete by construction. Recorded here because S5's rule
  is the thing that will be silently dropped.
- **The empty-list block invites creation in a denied tree**: on a missing dir the injected
  `(No skills available yet. You can create skills in `/analysis/`)` text nudges the model toward
  write_file — which the deny rule then answers with the recoverable error string. Accepted: the
  deny makes the invitation inert, and the pass-through exists only in the already-warned missing
  dir state. Do not fix by suppressing the middleware block (not a configurable) — fix in content
  or wiring if it ever misleads a real run.
- **The backend switch is global** — orchestrator + subagents gain real fs tools scoped to the skills
  tree; an agent could `ls` the tree or read a reporting skill it was not assigned (skills listed in
  its system block are the only advertised ones). Cosmetic; accepted.
- **Frontmatter drift**: the loader truncates `description` >1024 and warn-skips on missing
  name/description — a hand-edit could silently drop a skill. Mitigation: the new suite pins the two
  loaded names off the real dir.
- **`bun test src` cwd** = `apps/server` (verified scripts) — the real-dir suite's default path works;
  if a runner ever changes cwd, the suite keys off the injected path, never cwd, by design.

## Out of scope

- The redactor subagent, `write_report`, report-writer prompt/conf role wiring (S6 — it consumes the
  `"/reporting/"` group from this slice's content, and inherits the deny-write rule; see Risks #1
  for the S6 obligation).
- AGENTS.md + README prose pass beyond committing the user's `## Skills` tree (S7).
- Any data-integration / config / kpi-generator change; no conf section (skills are code-tracked
  content, not operator config — the `llm:`/`domains:` parse stays the only conf consumers).
