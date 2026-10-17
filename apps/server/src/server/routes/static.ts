/**
 * The built SPA over the API's server: static serving for `apps/frontend/build`,
 * served SAME-ORIGIN with `/api` (the phase-1 topology: dev proxies only `/api`
 * in Vite, prod serves the SPA from :3000 — no CORS ever).
 *
 * Registered LAST in `buildApp`, GET-only: a concrete `/api` route always wins
 * over the wildcard fallback (pinned by the static suite, not assumed from the
 * router docs), and non-GET keeps hono's default bare 404.
 *
 * **The `/api` DECLINE is the handler's own first statement, router-truth**
 * (frontend-03 constraint): hono's `*` fallback is REACHABLE by unmatched
 * `/api` GETs the gate middleware let through, and the router's
 * registration-order wins are not a contract to lean on for bypasses. So the
 * group declines every `/api` path itself — the files.ts-dialect JSON 404,
 * never index.html, never a 500 — which is what restores the honest
 * unmatched-API 404 in BOTH build states (a missing build dir must never
 * answer an API path with the FRONTEND remedy).
 *
 * **Path safety is the files.ts containment pattern, generalized to nested
 * asset trees**: the URL is decoded ONCE, the web root's one leading slash is
 * stripped, the remaining path is resolved against `buildDir`, and the
 * containment assert refuses any escape (files.ts asserts
 * `dirname(target) === dir`; the SPA's assets nest under `_app/`, so the same
 * rule reads `target` stays under `buildDir` — an inline filename like
 * `index.html` is the dirname case of the general form). An encoded absolute
 * (`/%2F…`) is refused BEFORE resolve, and the whole check is
 * 404-before-read, over the dir the composition INJECTED (`staticBuildDir`),
 * never computed here.
 *
 * **Fallback honesty**: a GET whose final segment carries an extension (the
 * card's static suffix list, open-ended) resolves to a concrete artifact —
 * it serves or answers an honest JSON 404 (a stale hashed asset fails
 * loudly; a script loading HTML would be the dishonest fallback). A
 * path-shaped GET (no extension at all: `/`) falls back to `index.html` —
 * which resolves under the SAME rule, so an interrupted shell answers the
 * SAME remedy JSON 404 as a missing dir, never an empty-body 404, never a
 * thrown read.
 *
 * **The `/reports` subtree is the SPA shell, BEFORE the extension lock**
 * (agent-output-01 T2): report deep links are CLIENT routes whose name
 * includes `.md`, so `/reports/<name>.md` — hit by a hard reload or a pasted
 * URL — rides the same `serveShell` answer as the fallback instead of the
 * stale-asset 404 the extension lock would give it. The branch reads
 * nothing (it is the shell); the report FILE itself is served only through
 * the bearer-gated `/api/reports/:name`.
 *
 * **MIME + cache are explicit and deterministic**: this module's own MIME
 * table (Bun's `Bun.file` type sniffing is NOT consulted — an explicit
 * header is set on every file response), `_app/immutable/` paths RELATIVE to
 * the build dir carry the 1y immutable cache line (an `immutable` segment in
 * the build dir's ANCESTORS must not decide the header — the decision reads
 * `relative(buildDir, target)`), everything else is must-revalidate, and
 * `X-Content-Type-Options: nosniff` rides every static response.
 */

import { existsSync, statSync } from "node:fs";
import { extname, relative, resolve, sep } from "node:path";
import type { Context, Hono } from "hono";

/** The narrow face the static routes lift from `ServerDeps` — the one injected dir. */
export interface StaticRouteDeps {
	/** The built frontend (`apps/frontend/build`), derived by `resolvePaths` (`staticBuild`). */
	buildDir: string;
}

/**
 * The remedy the missing/absent build answers with — the ONE honest body for
 * a fresh clone (or a dev flow that skipped `bun run build`), named so the
 * fix is exactly one command.
 */
export const MISSING_BUILD_REMEDY = "The frontend build is missing; run `bun run build` at the repository root.";

/**
 * The explicit MIME table, kept deterministic and testable: extension (no
 * dot, lowercase) → header value. Bun's own file-type table is NOT consulted.
 * Unknown extensions fall back to `application/octet-stream` — honest for a
 * build artifact this repository produced.
 */
export const STATIC_MIME_TYPES: Record<string, string> = {
	html: "text/html; charset=utf-8",
	js: "text/javascript; charset=utf-8",
	mjs: "text/javascript; charset=utf-8",
	css: "text/css; charset=utf-8",
	json: "application/json",
	map: "application/json",
	svg: "image/svg+xml",
	woff: "font/woff",
	woff2: "font/woff2",
	txt: "text/plain",
	ico: "image/x-icon",
};

/** The fallback's own type — `index.html` is ALWAYS this, never sniffed. */
const INDEX_MIME = "text/html; charset=utf-8";
const OCTET_STREAM = "application/octet-stream";
const NOSNIFF = "nosniff";

/** The cache split: hashed `_app/immutable/**` assets are 1y-immutable; everything else revalidates. */
export const CACHE_IMMUTABLE = "public, max-age=31536000, immutable";
export const CACHE_REVALIDATE = "public, max-age=0, must-revalidate";

/** The SPA fallback file, resolved against the injected build dir. */
const INDEX_FILE = "index.html";

/** The files.ts 404 dialect: `{ error }` with a string, never HTML, never hono's default text. */
function notFound(c: Context, name: string): Response {
	return c.json({ error: `No file '${name}'.` }, 404);
}

/** The missing-build 404: the same dialect, the remedy line as the body. */
function buildMissing(c: Context): Response {
	return c.json({ error: MISSING_BUILD_REMEDY }, 404);
}

/**
 * The SPA shell answer, shared by the `/reports` subtree and the path-shaped
 * fallback: served, or the missing-build remedy — the SAME contain + real-file
 * rule as any asset (a dir-present/index-missing build answers the remedy,
 * never an empty body, never a throw).
 */
function serveShell(c: Context, buildDir: string): Response {
	const shell = resolve(buildDir, INDEX_FILE);
	if (contained(buildDir, shell) && isFile(shell)) {
		return serveFile(c, buildDir, shell, INDEX_MIME);
	}
	return buildMissing(c);
}

/** `existsSync` + a real file (a directory or a vanished entry is not servable), never a 500. */
function isFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

/**
 * The files.ts containment assert (`dirname(target) === dir`), generalized to
 * the SPA's nested asset tree: the resolved target must BE the build dir or
 * sit under it. Traversal-shaped resolutions (`../`, decoded absolute) fail
 * here, 404-before-read.
 */
function contained(buildDir: string, target: string): boolean {
	return target === buildDir || target.startsWith(buildDir + sep);
}

/**
 * The cache-split predicate, decided on the path RELATIVE to the build dir:
 * an `immutable` segment inside the BUILD OUTPUT is the hashed bundle; an
 * `immutable` segment in the build dir's OWN ANCESTOR chain must never leak
 * the header on to the shell (a fresh build stays visible on the next
 * reload). Cards: frontend-03 (relative-path rule, phase-3 review NIT).
 */
function immutablePath(buildDir: string, target: string): boolean {
	return relative(buildDir, target).split(sep).includes("immutable");
}

/** The headers every static file response carries — explicit Content-Type, the cache line, nosniff. */
function fileHeaders(buildDir: string, targetPath: string, contentType: string): Record<string, string> {
	return {
		"Content-Type": contentType,
		"Cache-Control": immutablePath(buildDir, targetPath) ? CACHE_IMMUTABLE : CACHE_REVALIDATE,
		"X-Content-Type-Options": NOSNIFF,
	};
}

/**
 * Serve one contained file through `Bun.file`'s stream — memory-free,
 * per-request, the files.ts serve posture — with the explicit MIME header
 * (Bun's own type table is never consulted).
 */
function serveFile(c: Context, buildDir: string, targetPath: string, contentType: string): Response {
	return c.body(Bun.file(targetPath).stream(), 200, fileHeaders(buildDir, targetPath, contentType));
}

/**
 * Register the static group on the app — LAST, after every `/api` group, so
 * the router's concrete-over-wildcard precedence decides the API (pinned by
 * the suite). GET-only: a non-GET on a non-`/api` path keeps hono's default
 * bare 404, exactly as before this group existed.
 */
export function registerStaticRoutes(app: Hono, deps: StaticRouteDeps): void {
	// The injected root, resolved ONCE: the dir static.ts contains to, the
	// every-injected-dir-group rule this repo's file routes share.
	const buildDir = resolve(deps.buildDir);

	app.get("*", (c) => {
		// THE FIRST DECISION, before any path work: decline `/api` in both
		// build states. The wildcard IS reachable by unmatched, tokened API
		// GETs the gate middleware let through — see the module header.
		const path = c.req.path;
		if (path === "/api" || path.startsWith("/api/")) {
			return notFound(c, path);
		}

		// The `/reports` SUBTREE is the SPA shell (agent-output-01 T2), ordered
		// BEFORE the decode/contain + extension lock: a report deep link is a
		// CLIENT route whose name includes `.md` (the file itself is only ever
		// served through the bearer-gated `/api/reports/:name`), so a hard
		// reload or pasted `/reports/x.md` must land the app — the extension
		// lock would wrongly answer the honest stale-asset 404. The branch
		// READS NOTHING (it is the shell), so traversal-shaped decodings under
		// it never touch the filesystem; a malformed name lands the app too,
		// where the full-report view's own per-name error state handles it
		// honestly. The shell answer rides serveShell: served, or the missing-
		// build remedy in BOTH missing-build states, exactly as the fallback.
		if (path === "/reports" || path.startsWith("/reports/")) {
			return serveShell(c, buildDir);
		}

		// Missing build (the fresh-clone / pre-`bun run build` state): every
		// static GET answers the remedy — containment first, no reads.
		if (!existsSync(buildDir)) {
			return buildMissing(c);
		}

		// One decode round: the router normalizes dot-encodings, the
		// percent-encoded `%2f` survives to here, and `%2e%2e` reaches resolve
		// AS `..` — which the contain assert below refuses. A broken encoding
		// and a filename-shaped traversal pitch are refusals, not reads.
		let decoded: string;
		try {
			decoded = decodeURIComponent(path);
		} catch {
			return notFound(c, path);
		}
		if (decoded.includes("\0") || decoded.includes("\\")) {
			return notFound(c, path);
		}
		// The web root owns the ONE leading slash: an encoded second one is the
		// absolute filesystem pitch (`/%2Fetc%2Fhosts`), refused BEFORE resolve —
		// the canary matrix's "absolute" vector, answered honestly instead of
		// quietly resolving inside the build dir as a fallback miss.
		if (decoded.startsWith("//")) {
			return notFound(c, decoded);
		}
		// Now the web-root slash is stripped and the RESOLUTION is relative to
		// the injected dir; containment below is what refuses any surviving `..`
		// escape — 404-before-read, no read outside the build dir ever happens.
		const target = resolve(buildDir, decoded.startsWith("/") ? decoded.slice(1) : decoded);
		if (!contained(buildDir, target)) {
			return notFound(c, decoded);
		}

		// Extension-locked: a final segment with ANY extension is an artifact —
		// it serves as that artifact or fails honestly, never the SPA fallback
		// (the stale-hashed-asset honesty). The card's static suffix list is
		// open-ended: a mapped extension serves its pinned type, an unmapped
		// one serves `application/octet-stream` (honest for a build artifact),
		// and a missing artifact of either kind answers the JSON 404.
		const extension = extname(target).slice(1).toLowerCase();
		if (extension !== "") {
			if (!isFile(target)) {
				return notFound(c, decoded);
			}
			return serveFile(c, buildDir, target, STATIC_MIME_TYPES[extension] ?? OCTET_STREAM);
		}

		// Path-shaped: the SPA fallback — the same serveShell answer the
		// `/reports` subtree rides. The shell resolves under the SAME contain +
		// real-file rule as any asset — a dir-present/index-missing build
		// answers the remedy, never an empty body, never a throw.
		return serveShell(c, buildDir);
	});
}
