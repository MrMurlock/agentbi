# Domain agents render SVG charts to disk; reports embed them by id

- Status: Ready (shaped + challenge-approved; user-locked: Option A ownership, SVG-only, `plot:<id>` tokens, authoring skill)

## Outcome

A domain subagent can call `create_plot` with a reference id + a Vega-Lite spec and get back a content-addressed SVG under `plots/`; the orchestrator (or any later delegation) can pass plot ids to the redactor, whose `write_report` accepts an optional `plots: string[]` and embeds the corresponding images into the written report as `plot:<id>` tokens. Numbers never leave the data layer into the LLM, and the SVG render never uses the LLM. The primary consumer of report markdown is a future web app's markdown→HTML pipeline, which maps `plot:<id>` to its own plot resource route. Observable: `bun run start`, ask for a chart on a domain (guided by the new `/analysis/plotting/` skill), then ask for a report containing that plot.

Non-goals (v1): no PNG/PDF, no canvas/node-canvas native deps, no plot listing/read/delete tool, no HTTP route (`GET /plots/:id.svg` is a future web-app slice; only the id format and the `plot:<id>` token contract are designed for it), no lifecycle/cleanup, no chart-interpretation layer, no spec pre-validation beyond what the zod input guard and Vega-Lite's own compiler enforce — BUT the data-ownership guard is not part of that non-goal: the tool must reject any spec carrying a data source at any depth (`data`/`datasets`/`url` outside the tool's own injected rows), so charted numbers can only come from the data layer.

## Scenarios

- Given a domain subagent with a valid `referenceId` and a well-formed Vega-Lite spec (authored with the `/analysis/plotting/` skill loaded), when it calls `create_plot`, then the deterministic id (sha256 of data+spec, first 16 hex) names a new `plots/<id>.svg`, and the tool response carries `{ id, path }` (the absolute path is for the caller's logs only — reports never use it).
- Given the same spec and same data again, when `create_plot` runs, then re-rendering overwrites nothing: the same id maps to the same file (dedupe by construction).
- Given an unknown `referenceId` or a spec Vega-Lite rejects, when `create_plot` is called, then a mapped `ToolSurfaceError` reaches the subagent, stdout stays silent, and no file is written.
- Given a resolved reference whose rowCount exceeds the plot cap (5,000), when `create_plot` is called (detected by reading with `limit = cap + 1` and checking the returned total rowCount), then the tool errors naming the cap and the actionable remedy: aggregate/filter via `operate_reference` into a derived reference and plot *that* — it never truncates silently.
- Given a redactor `write_report` call with `plots: [<valid ids>]`, when the report is written, then the file ends with a plot section composed by the *tool*: `## Gráficos` followed by one `![<alt>](plot:<id>)` line per id, in the order given — the LLM never writes a link token or a file path.
- Given `write_report` with one or more plot ids that do not resolve to `plots/<id>.svg`, when the call executes, then the tool errors listing the missing ids and no report file is written.
- Given a report written without `plots` (the common case unchanged), when the call executes, then the content is written byte-for-byte exactly as today.
- Given an optional `plots: { path }` conf section, when `ConfigLoader.get()` validates it, then it follows the `reports:` pattern (REP1/REP2 analogs); absent section → resolver default `<base>/plots`.

## Constraints

- 8th domain tool: `DOMAIN_TOOL_NAMES` and the compile-checked `toolByName` map in `apps/server/src/agents/domain-subagents.ts` gain `create_plot`; the redactor's tool list stays exactly `[write_report]` (redactor.test.ts pins the count).
- Render engine: `vega-lite` compile → `vega` View (`renderer: "none"`) → `view.toSVG()`. New deps `vega` + `vega-lite` go in **apps/server** only (only the server renders). Spec emitted inline by the LLM as JSON; rows injected by the tool into `spec.data` inline values. (Smoke-tested working under Bun 1.3 in this repo; confirm the Vega-Lite Node-engine version gate in-slice.)
- Tool record convention: `KpiTool { name, description (Spanish), strict zod schema, invoke }`; reuse `parseToolInput`, `withToolError`; no `console.*` in the tool channel.
- Conf section `plots?: { path }` in `packages/config` `ConfDefinitionSchema` mirrors `embeddings`/`reports`; app-side resolver mirrors `resolveReportsDir` (`resolvePlotsDir(conf, fallback, cwd)`, composed in `main.ts`); `resolvePaths()` derives `plots: join(base, "plots")`.
- Gates untouched: one `new ConfigLoader` site, one `publish` call, no `test → src/main.ts` imports; all tests offline (`bun test src`) except one optional live smoke.
- **Embedding contract is the id alone**: reports embed `plot:<16hex>` tokens; the future server route (SPA-served or standalone — the token does not care) resolves `<id>` to the file it owns under its plots path. Nothing about directories, URLs, or extensions is promised to markdown consumers; the `<16 hex>` id is the whole contract, greppable as `plot:[a-f0-9]{16}`.
- **The vega-lite `spec` field's zod type is pinned**: the tool schema is `z.object({ referenceId: z.string().min(1), title: z.string().max(120).optional(), spec: z.record(z.string(), z.unknown()) }).strict()` on the *outer* input (per convention) where **`spec` itself is a LOOSE `z.record(z.string(), z.unknown())` — canonical zod v4 two-arg spelling — never `.strict()`, never an enumerated chart-command shape, never a declared `$schema` property in our zod surface.** Rationale: `asLangChainTool` converts via `z.toJSONSchema({ io: "input", target: "openapi-3.0" })` at spec-build time — a `.strict()` spec object renders `additionalProperties: false` and would reject real Vega-Lite specs, and record conversion is the quirk zone that fails at boot for *every* domain subagent at once. Vega-Lite's own compiler is the real spec validator at call time.

## Embedding convention (decision — user-locked)

**The tool composes an id-scheme token: `![<alt>](plot:<id>)`.** The primary consumption of report markdown is the *future web app's markdown-rendering pipeline*, not a disk editor; the web app may be an SPA served *through* the server process or standalone — `plot:<id>` maps to whichever plot route the web phase decides, in both topologies, with zero re-encoding. The tool's composition side is fixed: the LLM never writes links; the redactor only passes ids in `plots[]`; `write_report` appends the section.

- **Alt text: a single Spanish generic `Gráfico`, no title storage.** The id alone carries no title; storing titles would need a sidecar or filename parsing — more machinery than the slice owes; the future web route can render a richer figure header from the id if it wants. Additive later if needed.
- **Accepted residual (stated per user direction): a report `.md` opened in a plain editor shows the plot as a non-rendering link token** — the id stays visible and greppable, but no chart appears. User explicitly prioritizes web rendering over editor viewing.
- **Flagged residual (scoped out, recorded so nobody "fixes" it later):** anything that renders report markdown without a `plot:` scheme handler (GitHub, editors, other consumers) sees a dead link. The web pipeline is the designated renderer.

## Delivery slices

1. **Conf plumbing**: `plots?: { path }` schema in `packages/config` + REP analog tests; app-side `resolvePlotsDir` + `resolvePaths().plots` + `main.ts` composition + resolver tests + example conf. — verification: `bun --filter=config run test`, `bun --filter=server run test` (resolver/boot suites); observable: a conf with `plots:` validates, boot composes the dir.
2. **`create_plot` tool + its authoring skill** (one capability, guidance and tool land together): renderer seam (vega-lite → SVG), data-layer read, id derivation, plots-dir writes into `tools/` registry; 8th tool on every domain subagent; new tracked `src/agents/skills/analysis/plotting/SKILL.md` (Spanish): frontmatter mirroring existing analysis siblings (`analysis/bi-analysis/SKILL.md:1-21` shape) — `name: plotting`, the multi-sentence Spanish activation `description` (this is the text skills-wiring disclosure renders, model-visible), `version`, `idioma`, `entradas.{obligatorias,opcionales}`, `salidas`; **budget ≤80 total lines (~20 frontmatter + ~50–60 body)**; body scope tightly: minimal spec anatomy (mark + encoding), 3–5 common recipes (bar/line/scatter/stacked bar), the data contract (tool injects rows; the spec carries NO data block; field names come from `describe_reference`'s schema), and the most common failure modes (wrong field names, invalid enum values, missing required encoding) — explicitly including the create_plot invocation (`referenceId`, `spec`, `title?`) **as a stated deliberate convention amendment: skills MAY pin app-owned tool contracts**, with the accompanying one-line prose edit in `analysis/bi-analysis/SKILL.md` scoping its existing "non-fixing tool names" / no-code-generation rule to capability-level skills, so the tree stays self-consistent. Mounts by convention — verified against `agent-runtime.ts`: `DOMAIN_SKILL_SOURCES = ["/analysis/"]` covers every domain subagent, no runtime wiring change. Tool description carries one short pointer line ("usa la habilidad /analysis/plotting/ para construir el spec"), nothing more. — verification: new offline tool suite (scripted data layer, one real tiny-spec render), domain-subagents wiring test update, prompts-binding/skills-wiring suite sees the new skill, `bun test src`, **plus a converted-schema assertion mirroring agent-runtime.test.ts's rejected-keyword scan: (a) the create_plot zod schema converts cleanly through `z.toJSONSchema({ io: "input", target: "openapi-3.0" })` without throwing, and (b) the converted JSON-Schema contains no banned keywords (`$schema` never appears; the spec property converts as a permissive object type).**
3. **`write_report` extension + narration**: optional validated `plots: string[]`, tool-composed `## Gráficos` section of `![Gráfico](plot:<id>)` lines, one-line instructions in `prompts/report-writer.md` + `/reporting/reporte-ejecutivo/SKILL.md` (and only there — reporting skills mention plots only if the report class embeds them). — verification: report-tool suite + redactor schema tests updated (including the amended, now-scoped "bytes verbatim" pin), `bun test src`; optional live: `bun run start` → ask for a chart then `bajo-demanda` report including it.

The three slices stay inside one card: the slice boundaries each introduce exactly one responsibility (conf contract → renderer/tool+its authoring guidance → report embedding), and each is independently observable.

## Verification

- Profile: local-real (real vega render, real filesystem, scripted data layer — no network, no LLM).
- Evidence: offline suites prove schema/errors/wiring/dedupe/`plot:<id>` composition and one real SVG byte-level render; slice 2 additionally asserts the converted tool schema is boot-safe (convertibility + keyword scan); a single live run (`bun run start`: chart request + report) is the manual end-to-end proof.
- Rationale: the risk concentrated in this change is spec-schema convertibility (it fails all domains at boot if wrong), filename/id composition, and the redactor schema regression — all local seams; the LLM boundary is already covered by existing agent-runtime fakes.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Chart spec + data → SVG, content-addressed id on disk | `apps/server/src/agents/tools/plot-tools.ts` (e.g. `makePlotTools({ plotsDir, getRows, now? })`) | `KpiTool` record `create_plot`; input `{ referenceId, spec (loose two-arg record), title? }` → output `{ id, path }` | vega/vega-lite render seam; `dataLayer.read` via injected getter; shared `errors.ts` | offline tool suite: scripted layer + real render of a minimal spec + converted-schema keyword assertion |
| Vega-Lite authoring guidance | `src/agents/skills/analysis/plotting/SKILL.md` (tracked, Spanish, ≤80 lines) | prose + frontmatter in the sibling-tracked shape (`name: plotting`, Spanish activation description, version/idioma/entradas/salidas); carries one deliberate convention amendment — skills may pin app-owned tool contracts (create_plot invocation + spec shapes); scoped edits in bi-analysis prose keep the rule coherent | skills root resolution only (already wired) | skills-wiring/prompt-fidelity pins |
| Plots dir contract + resolution | `packages/config` (schema key) + `apps/server/src/plots-dir.ts` + `resolve-paths.ts` + `main.ts` | `plots?: { path }` in `ConfDefinitionSchema`; `resolvePlotsDir(conf, fallback, cwd)`; `resolvePaths().plots` | conf loader only | config REP-analog tests + resolver tests |
| Runtime wiring of the 8th tool + deps threading | `apps/server/src/agents/agent-runtime.ts` + `domain-subagents.ts` | `DOMAIN_TOOL_NAMES` + `toolByName` entry; runtime threads `plotsDir` from composition into the tool factories | plots dir resolution (injected, not imported) | domain-subagents/agent-runtime suite updates |
| Report embedding of existing plots | `apps/server/src/agents/tools/report-tools.ts` (`makeReportTools(reportsDir, { plotsDir, now? })`) + `redactor.ts` `RedactorSpecDeps` gains `plotsDir` | `write_report` schema gains `plots?: string[]` (16-hex, bounded count ≤4, unique); unknown ids → error listing them; tool appends `## Gráficos` + `![Gráfico](plot:<id>)` lines | plots dir existence check; report filename composition unchanged | redactor.test.ts schema/count pins + report-tool suite |
| Test-harness parity | `src/agents/__tests__/scripted.ts` (+ per-suite call sites) | harness gains a defaulted temp `plotsDir` alongside its defaulted temp `reportsDir` | none new | redactor/report suites stay offline |
| Plot narration (what create_plot is for; the subagent surfaces returned ids in its answer, the orchestrator forwards them in the redactor task, ids travel in `plots[]` and links are tool-composed — the model never writes `plot:` tokens or file paths in content) | `prompts/subagent.md`, `prompts/orchestrator.md`, `prompts/report-writer.md`, `reporte-ejecutivo/SKILL.md` | prose only, tracked | none | prompts-binding/agent-runtime prompt-fidelity pins |

### Illustrative shape

```ts
// tools/plot-tools.ts — ownership sketch, not a spec
makePlotTools({ plotsDir, getRows, now? }): KpiTool[]   // or a single makeCreatePlot
//   schema: z.object({
//     referenceId: z.string().min(1),
//     title: z.string().max(120).optional(),
//     spec: z.record(z.string(), z.unknown()),  // LOOSE two-arg zod v4 spelling
//   }).strict()                                  // strict applies to the outer input bag only
//   invoke: read with getRows(referenceId, cap + 1) → error mapped if total rowCount > cap
//     → inject rows into spec.data → compile+toSVG (internal seam compileSpecToSvg)
//     → sha16(finalSpec+rows) → write plotsDir/<id>.svg → { id, path }

// tools/report-tools.ts — extension
makeReportTools(reportsDir, { plotsDir, now? })
//   plotsDir is REQUIRED, threaded beside reportsDir; options bag stays one bag (no new
//   positional). Schema adds:
//     plots: z.array(z.string().regex(/^[a-f0-9]{16}$/)).max(4).optional()
//   invoke: if plots present {
//     ids not existing as plotsDir/<id>.svg → ToolSurfaceError listing all missing ids, no write
//     else append "\n## Gráficos\n" + one `![Gráfico](plot:<id>)` line per id, in order;
//     composition is entirely the tool's — no paths in the LLM's hands
//   } else { content written byte-for-byte, unchanged behavior }
//   docstring invariant amended in-slice: "bytes verbatim" applies to content alone;
//   the plot section is the tool's own addition, present only when plots is non-empty.
```

### Design constraints

- Coordination hidden from callers: how rows land in the spec and how the id is derived are internal to `create_plot`; the subagent sees `{ referenceId, spec, title }` → `{ id, path }`. How `plot:<id>` tokens are composed is internal to `write_report`; the redactor only passes ids.
- **Signature ripple (settled, carried)**: `plotsDir` REQUIRED as a key in the single options bag (`makeReportTools(reportsDir, { plotsDir, now? })`, no new positional), threaded through `RedactorSpecDeps` (~5 test call sites updated) and `scripted.ts` (defaulted temp `plotsDir` beside temp `reportsDir` so existing harness call sites stay untouched); missing `plotsDir` at construction is a throw (bug-catcher), and `write_report` without `plots` never touches the plots dir.
- Responsibilities deliberately separated: rendering (deterministic, filesystem) vs. report composition (LLM-facing schema) vs. conf resolution — different dependencies and change reasons; the redactor never gains the render tool by decision; guidance lives in a tracked skill, not in the tool's schema.
- Public surface justified by: `vega/vega-lite` stay internal to the plot tool module; `data-integration` is consumed only through its existing read/reference surface (no data-integration changes); nothing new is exported from `tools/` beyond the conventional tool records.
- Existing capabilities evaluated: Vega-Lite direct spec vs. an interpretation layer — direct spec wins, with the `/analysis/plotting/` skill as the guidance home (VISUALIZATION_TYPES stays DB-side data in `list_kpis`). Schema pre-check vs. compile-as-validator — compile is the validator; the slice-2 keyword assertion is the boot-safety net. Id hashing vs. timestamping — hash gives dedupe and the web route's addressing for one `crypto.sha256` line; no sidecar keeps the plots dir self-contained: one file per plot, no index to corrupt. Skill vs. description-only guidance — the tracked skill wins (user-locked), but only under the amended convention (pinned tool contracts in teaching skills), which is why the bi-analysis scoping edit is in-scope; without it the new skill would violate the tree's own prose rules from day one.

### Design decisions resolved by challenge

- **makeReportTools / buildRedactorSpec signature — REQUIRED, mirroring reportsDir.** Both dirs are always resolvable at composition time (conf section or `<base>/plots` default, both exist after slice 1); optional-with-error would make the absent dependency a deferred runtime failure instead of a construction-time contract. Ripple enumerated above.
- **Plotting skill: frontmatter + convention amendment.** The skill keeps the full sibling frontmatter shape (the activation description is load-bearing — it is the model-visible disclosure each domain subagent sees), so its body budget is ~50–60 lines inside an ≤80-line file. Because it necessarily names `create_plot` and its parameters — which the current mixed analysis-skill prose forbids ("skills should not fix tool names", bi-analysis/SKILL.md:63) — the card treats that as a deliberate, recorded convention amendment: **skills may pin app-owned tool contracts (invocation shapes, declared tool names) when the skill teaches how to invoke them**, while capability-level skills remain name-agnostic; the one-line scoping edit in bi-analysis prose is part of slice 2 so the tracked tree never contradicts itself (skills-wiring tests must pass with both files changed together).
- **Double-embedding failure mode** (model inlines an image in `content` AND passes `plots[]`): prevented by narration, not by parsing content — the report-writer/reporte-ejecutivo line states that plot ids go in the `plots` field only and all link composition belongs to the tool; no content scan.
- **Cap contract, in one sentence**: `create_plot` validates capacity by asking the data layer to read with `limit = cap + 1` — a returned total rowCount above the cap (5,000) is a mapped `ToolSurfaceError`, never a silent truncation. The 5,000-vs-read_reference's-100 asymmetry is deliberate: the model can reason over a tabulated 100-row sample, but a chart needs the full series, which the LLM cannot and must not transcribe — the data path exists precisely so numbers skip the LLM.
- **Amended pinned invariant**: "bytes verbatim" remains true but is now *scoped*: report content is written byte-for-byte; the plot section is the tool's own trailing addition, present only when `plots` is non-empty. The docstring and redactor.test.ts pin are amended inside slice 3, never violated by the default (no-`plots`) path.

### Alternatives considered

- **Redactor owns `create_plot`** (fetches data at report time): rejected — it would either give the redactor subagent access to domain references (out of scope for its role) or require re-resolving and re-reading data the domain subagent already had in hand; Option A keeps rendering where the data is, per the locked user decision.
- **Spec validation via a schema pre-check vs. compile-as-validator**: a hand-written spec schema duplicates what Vega-Lite's compiler already enforces and is the boot-failure risk flagged in challenge (every domain at once); compile-time validation with a loose `z.record(z.string(), z.unknown())` surface is the chosen single source of truth, with the converted-schema assertion as the boot-safety net.
- **Dependencies at repo root vs. apps/server**: apps/server wins — only the server renders, and root-level `vega`/`vega-lite` would imply a dependency that `config` and `kpi-generator` (whose surface tests fail foreign-package imports) never use.
- **Skill placement — dedicated skill tree node vs. prose inside the tool description**: a dedicated tracked `plotting/SKILL.md` wins (user-locked); it rides the existing `/analysis/` mount with zero runtime change, keeps the description short, and gives the authoring guidance a home it can grow in without inflating the tool record.
- **Slice split**: three delivery slices (conf plumbing → plot tool + authoring skill → report embedding), split by verifiability rather than architecture — the plot capability is one deep module (spec in, path out, rendering and hashing inside); the skill belongs to slice 2 because a tool and its authoring guidance are one capability: shipping the tool without guidance feeds the LLM a JSON Schema alone, which is exactly the shorthand path to avoid.
