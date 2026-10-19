/**
 * Where everything this app reads and writes lives.
 *
 * One function, nine answers. Before this module the app had *three* answers to
 * "where is it": `config-path.ts` for the metric-layer root, a relative
 * untracked-sample-tree literal inside the composition for the import inputs,
 * and `data-integration`'s own `DUCKDB_PATH`-or-`./data/bi.db` schema default for
 * the database file. Three is how the process that serves the layer and the
 * process that generates it come to read and write different ones without either
 * noticing — and the second of those was wrong already, resolving against
 * `apps/server` while the files live at the repository root.
 *
 * Resolution is `env` over `base`, and both are parameters so a caller — or a
 * case — can supply them and get the same answer the process would.
 *
 * **This module touches nothing.** It says where the layer root *is*; creating it
 * when absent is the boot path's job, and a resolver that created directories
 * would make "the root does not exist" unreachable as a state, which is the
 * state the cold-start signal is read from.
 */

import { join } from "node:path";

export interface ResolvedPaths {
	/** The metric-layer root, handed straight to `ConfigLoader`. */
	root: string;
	/**
	 * The derived database, passed **explicitly** into `DataIntegration` as
	 * `structured.databasePath` rather than left to that package's relative
	 * default — which resolves against the process's cwd, and so names a
	 * different file depending on who started the process.
	 */
	dataFile: string;
	/**
	 * The operational schema script, or `undefined` when it is not configured.
	 *
	 * Undefined on purpose. `data/import/` is untracked (the repo-root data tree
	 * ships the tracked metric layer, never the operator's import inputs), so a
	 * fresh clone has nothing to name, and a literal that resolves against the
	 * wrong base is a path that does not exist. The default lives in the package script.
	 */
	schema?: string;
	/** The operational workbook, or `undefined`, for exactly the same reason. */
	excel?: string;
	/**
	 * The company-context import directory, or `undefined` when not configured —
	 * the third import input, same reason as `schema`/`excel` (`data/import/`
	 * carries the inputs, untracked — the default lives in the `db:docs:import` package script).
	 * Taken verbatim: normalizing it is the scanner's job, at the point the
	 * scanned file becomes a stamped identity.
	 */
	docs?: string;
	/**
	 * The tracked skills content root (`src/agents/skills`) — the directory the
	 * runtime mounts its read-only `FilesystemBackend` over. Derived like the
	 * database default, NOT env-overridable like the imports are: it is tracked
	 * repo content, the agents-layer `prompts/` precedent, and an operator
	 * variable could only name a tree that is not the one committed.
	 */
	skills: string;
	/**
	 * The derived reports directory the agent layer's `write_report` tool
	 * delivers `.md` reports into (`<base>/reports`). Derived like `skills`,
	 * NOT env-overridable: the location (where the deliverables land) is
	 * configuration, and the operator's override — an OPT-IN conf `reports:`
	 * section — is composed in `main.ts` beside the resolver answer (see
	 * `src/reports-dir.ts`), never here: this file reads env, not operator
	 * conf, and touches nothing.
	 */
	reports: string;
	/**
	 * The derived plots directory the `create_plot` tool writes SVG
	 * renders into (`<base>/plots`). Derived like `reports`, NOT
	 * env-overridable: the location is configuration, and the operator's
	 * override — an OPT-IN conf `plots:` section — is composed in `main.ts`
	 * beside the resolver answer (see `src/plots-dir.ts`), never here: this
	 * file reads env, not operator conf, and touches nothing.
	 */
	plots: string;
	/**
	 * The built SPA frontend (`apps/frontend/build`) the hono server serves
	 * same-origin with the API (`src/server/routes/static.ts`, registered LAST
	 * on the app). The NINTH derived answer, joined skills-style from `base`
	 * — NOT env-overridable like the import inputs: an operator variable could
	 * only name a stale or vendored tree, and the repo-content precedent
	 * (`skills`) holds. The dir is created by `bun run build` at the
	 * repository root, never by this app — its absence is the static group's
	 * remedy 404 and serve.ts's ONE stderr warn, never a boot failure.
	 */
	staticBuild: string;
}

/**
 * A configured value, or `undefined`.
 *
 * The root `.example_env` is the template; its unconfigured keys ship as
 * `KEY=""`, so an empty string is what "not configured" looks like in this
 * repository. Treating it as configured
 * would resolve `CONFIG_ROOT=""` to a root of `""` — which `ConfigLoader` rejects
 * with "a metric layer root is required" and which no later message could tie back
 * to a mistyped env file. The same discipline this repository applies everywhere a
 * variable can be set and empty — `DUCKDB_PATH` was the first.
 */
function configured(env: NodeJS.ProcessEnv, key: string): string | undefined {
	const value = env[key];
	if (value === undefined || value.trim() === "") {
		return undefined;
	}
	return value;
}

/**
 * Resolve the nine paths, from `env` over `base`.
 *
 * A configured path is taken **verbatim** — not normalized, not `resolve`d against
 * anything. The card's whole policy for a root that does not exist is "no guard:
 * a mistyped path gets a fresh layer, which is visible in the boot log's root
 * line", and rewriting the operator's string would be exactly the rewriting that
 * makes it invisible. The *defaults* are absolute anyway, because `base` defaults
 * to `process.cwd()` and `join` preserves that.
 *
 * @param env Defaults to `process.env`.
 * @param base The directory the defaults are relative to. Defaults to `process.cwd()`.
 */
export function resolvePaths(
	env: NodeJS.ProcessEnv = process.env,
	base: string = process.cwd(),
): ResolvedPaths {
	return {
		root: configured(env, "CONFIG_ROOT") ?? join(base, "config", "kpis"),
		dataFile: configured(env, "DUCKDB_PATH") ?? join(base, "data", "bi.db"),
		schema: configured(env, "OPS_SCHEMA_PATH"),
		excel: configured(env, "OPS_EXCEL_PATH"),
		docs: configured(env, "DOCS_IMPORT_PATH"),
		// The derived answers with no env key: tracked content (skills), the
		// reports deliverable default (reports), and the built SPA (staticBuild)
		// are not operator-variable — the operator's reports override is conf
		// data composed in `main.ts`.
		skills: join(base, "src", "agents", "skills"),
		reports: join(base, "reports"),
		plots: join(base, "plots"),
		staticBuild: join(base, "..", "frontend", "build"),
	};
}
