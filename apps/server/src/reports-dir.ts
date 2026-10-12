/**
 * The one conf-composed reports directory.
 *
 * A `reports:` section in `conf.yaml` (`packages/config`'s schema is the
 * shape's authority) moves where the agent layer's `write_report` tool
 * delivers its `.md` reports: this module is the **only** caller-visible place
 * the operator's value becomes THE directory, and `main.ts` composes it
 * beside the resolver answer — `resolvePaths` stays conf-blind (it reads env,
 * never the conf file), so the override is operator DATA applied at the
 * composition site, the same kind as `buildEmbeddingFunction(conf)` beside it.
 *
 * The taken-verbatim contract: an absolute `path` replaces the fallback
 * byte-identically — no normalize, no trim — so a mistyped path stays visible
 * (an absolute wrong path is an operator error the filesystem reports as
 * written); a relative one resolves against `cwd` (injected, not
 * process-read, so a case can pin it deterministically). A session that
 * mistyped nothing sees `join(cwd, path)` exactly.
 */

import { isAbsolute, join } from "node:path";
import type { ConfDefinition } from "config";

/**
 * Resolve the reports directory: the conf's `reports.path`, or the
 * `resolvePaths` default it overrides.
 *
 * Null-conf-safe and section-absent-safe, exactly like `buildEmbeddingFunction`:
 * `conf === null` means "no conf.yaml", and an absent `reports` section means
 * "not overridden" — both hand back the fallback untouched.
 */
export function resolveReportsDir(
	conf: ConfDefinition | null | undefined,
	fallback: string,
	cwd: string = process.cwd(),
): string {
	const path = conf?.reports?.path;
	if (path === undefined) {
		return fallback;
	}
	return isAbsolute(path) ? path : join(cwd, path);
}
