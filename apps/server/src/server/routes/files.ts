/**
 * Files over the API: reports list/read and plot SVG serving — app-side file
 * routes, NOT `serveStatic` (the dirs are conf-overridable, so the handler
 * owns the paths it was injected with).
 *
 * **Path safety is validated by NAME, then asserted by containment**, the same
 * two-layer posture `report-tools.ts` writes reports with:
 *
 * - reports refer to plain `.md` filenames — no separators, no `..`, no null —
 *   written by the tool as `<class>-<slug>-<stamp>.md`; the route's regex is
 *   the filename's cheapest shape, and the composition's defense-in-depth
 *   assert (`dirname(target) === resolve(reportsDir)`) is unreachable when the
 *   regex holds and refuses anyway when it does not — an unknown name is a 404,
 *   never a traversal read.
 * - plots refer to the tool's id contract: 16-hex (`create_plot`'s
 *   schema-enforced id, the shape `report-tools` embeds as `plot:<id>`),
 *   + `.svg`, composed through `plotFileName` — the ONE filename author — so
 *   the two surfaces cannot desync.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { dirname } from "node:path";
import { Hono } from "hono";
import { plotFileName } from "../../agents/tools/plot-tools";

/** The narrow face the file routes lift from `ServerDeps` — the two injected dirs. */
export interface FileRouteDeps {
	reportsDir: string;
	plotsDir: string;
}

/** A plain `.md` filename: one segment, no slash (raw or percent-decoded), no backslash, no null. */
const REPORT_NAME = /^[^/\\\0]+\.md$/;
/** The plot filename over the tool's own id contract (16-hex). */
const PLOT_FILE = /^([a-f0-9]{16})\.svg$/;

/** The 404 the card states "by name": the error body names the file, not the filesystem. */
function notFound(c: { json(data: unknown, status?: number): Response }, name: string): Response {
	return c.json({ error: `No file '${name}'.` }, 404);
}

/** Race-safe enough for a listing: an entry that vanishes mid-scan is skipped, not a 500. */
function statOrNull(path: string): { size: number; mtime: string } | null {
	try {
		const stats = statSync(path);
		if (!stats.isFile()) {
			return null;
		}
		return { size: stats.size, mtime: stats.mtime.toISOString() };
	} catch {
		return null;
	}
}

export function registerFileRoutes(app: Hono, deps: FileRouteDeps): void {
	app.get("/api/reports", (c) => {
		const dir = resolve(deps.reportsDir);
		// The dir exists only once the first report was written; an empty listing
		// is the honest list, not an error.
		const entries = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [];
		const reports = entries
			.filter((entry) => entry.isFile() && REPORT_NAME.test(entry.name))
			.map((entry) => {
				const stats = statOrNull(resolve(dir, entry.name));
				return stats === null ? null : { name: entry.name, size: stats.size, mtime: stats.mtime };
			})
			.filter((report): report is { name: string; size: number; mtime: string } => report !== null);
		return c.json(reports);
	});

	app.get("/api/reports/:name", (c) => {
		const name = c.req.param("name");
		if (!REPORT_NAME.test(name)) {
			return notFound(c, name);
		}
		const dir = resolve(deps.reportsDir);
		const target = resolve(dir, name);
		// Unreachable while the regex holds — that is the point of the assert:
		// a composition regression must refuse to read, never read elsewhere
		// (report-tools' dirname assert, mirrored).
		if (dirname(target) !== dir) {
			return notFound(c, name);
		}
		if (!existsSync(target)) {
			return notFound(c, name);
		}
		return c.body(readFileSync(target, "utf-8"), 200, {
			"Content-Type": "text/markdown; charset=utf-8",
		});
	});

	app.get("/api/plots/:file", (c) => {
		const file = c.req.param("file");
		const plotId = PLOT_FILE.exec(file)?.[1];
		if (plotId === undefined) {
			return notFound(c, file);
		}
		const dir = resolve(deps.plotsDir);
		const target = resolve(dir, plotFileName(plotId));
		if (dirname(target) !== dir) {
			return notFound(c, file);
		}
		if (!existsSync(target)) {
			return notFound(c, file);
		}
		return c.body(readFileSync(target), 200, {
			"Content-Type": "image/svg+xml",
		});
	});
}
