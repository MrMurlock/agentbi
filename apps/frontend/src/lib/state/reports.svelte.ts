/**
 * Reports composition: the rune `$state` module driving off the `AgentBIApi`
 * seam's reports half (module map: "Chat / reports state composition").
 * Views render off this module only — they never import mock fixtures or
 * fetch logic.
 *
 * What it owns:
 * - the global report list, NEWEST FIRST (mtime desc, the server's stat-row
 *   order the fixtures mirror), each row display-derived through the pinned
 *   `parseReportName` grammar — `display === null` is the raw-name fallback
 *   the view renders, never a made-up title;
 * - the display composer the views share: humanized date (class badge label
 *   and size labels included), with the OPTIONAL stamp taking precedence
 *   over the mtime when the name parses (the card's "date parsed per the
 *   pinned filename grammar") and the mtime as the honest leftover;
 * - report CONTENT loading, keyed by name and shared by BOTH views (the
 *   preview drawer and the full view route land on the same cache entries):
 *   `loading` before the first response, `error` for the honest not-found,
 *   one fetch per name per page life. On arrival the markdown blob primes
 *   the plot cache — the SAME cache fills chat prose rides.
 *
 * It is a FACTORY (`createReportsState`) so the offline tests build a fresh
 * instance over a fresh mock (the auth seam is injectable for the same
 * reason); the module-level `reports` is the one instance the views compose
 * through.
 */

import { api } from "../api/index.js";
import type { AgentBIApi } from "../api/types.js";
import { parseReportName, type ReportClass, type ReportNameDisplay } from "../reports/parse-name.js";
import { auth, type AuthState } from "./auth.svelte.js";
import { plotCache } from "./plot-cache.svelte.js";

/** One row of the list: the seam's stat row plus the display parse. */
export interface ReportRow {
	name: string;
	size: number;
	/** ISO instant from the seam's stat row. */
	mtime: string;
	/** Parsed display; null → the view shows the raw name. */
	display: ReportNameDisplay | null;
}

/** One report's markdown read-back, per name. */
export interface ReportContent {
	status: "loading" | "ready" | "error";
	name: string;
	/** The markdown text when ready; null while loading or on error. */
	markdown: string | null;
	/** The failure text when errored (the mock's / phase-2 client's 404 relay). */
	error: string | null;
}

/** The readable face the views bind to. */
export interface ReportsStateView {
	readonly rows: ReportRow[];
	readonly loading: boolean;
	/** The name the preview drawer is open on; null = closed. */
	readonly previewName: string | null;
	/**
	 * The first-hydrate failure line (fix-slice-5 review amendment): set by
	 * the state-OWNED catch around `ensureReports`/`refreshReports` — the
	 * script-level `void` call sites never see a rejection. A 401 is the
	 * dialog's instead (the same `dialogOwnsFailure` family as chat). Cleared
	 * on any successful hydrate/refresh; `loading` flips false on a catch so
	 * the skeletons stop. Raw message: the view composes its own prefix line.
	 */
	readonly listError: string | null;
	/** The open preview's content (null while the drawer is closed). */
	readonly preview: ReportContent | null;
}

/** The actions the shell and the views call. */
export interface ReportsStateActions {
	/** Lazily hydrate the list — idempotent across mount effects. */
	ensureReports(): Promise<void>;
	/** Re-fetch the list now (a phase-2 world may mint reports mid-session). */
	refreshReports(): Promise<void>;
	/** Open the preview drawer on one report (loads its content). */
	openPreview(name: string): void;
	/** Close the preview drawer. */
	closePreview(): void;
	/**
	 * The staleness sweep (the phase-2 card, invoked by the layout's
	 * rehydrate hook on a token submit): settled per-name ERROR content
	 * entries are forgotten — the NEXT access to a swept name is one fresh
	 * attempt, and nothing re-runs the sweep on its own, so it is never a
	 * loop. Ready entries and in-flight loading entries survive untouched.
	 */
	clearErrorEntries(): void;
	/** Request one report's content (shared by drawer + full view); cached. */
	ensure(name: string): Promise<void>;
	/** The cached content for a name — null before its `ensure` ever ran. */
	content(name: string): ReportContent | null;
}

export type ReportsState = ReportsStateView & ReportsStateActions;

/** The badge labels for the class ids, for display only — never a rename of the ids. */
export const REPORT_CLASS_LABELS: Record<ReportClass, string> = {
	ejecutivo: "Ejecutivo",
	anomalias: "Anomalías",
	"bajo-demanda": "Bajo demanda",
};

/**
 * The `es` instant formatter, UTC-fixed: the server's stamps and mtimes are
 * both UTC — showing them in the visitor's timezone would lie about WHEN a
 * report was written. No timezone marker rides a plain date-time format.
 */
const INSTANT_FORMAT = new Intl.DateTimeFormat("es", {
	day: "2-digit",
	month: "short",
	year: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	hour12: false,
	timeZone: "UTC",
});

/** `20260928T102411Z` → the humanized instant. A non-conforming stamp comes back as itself. */
export function formatStamp(stamp: string): string {
	const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(stamp);
	if (match === null) return stamp;
	const [, year, month, day, hour, minute, second] = match;
	if ([year, month, day, hour, minute, second].some((part) => part === undefined)) return stamp;
	return INSTANT_FORMAT.format(
		new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second))),
	);
}

/** An ISO mtime instant → the same humanized form the stamps use. */
export function formatMtime(iso: string): string {
	const instant = Date.parse(iso);
	// NaN → date NaN → `Invalid Date`; a broken mtime shows the raw string.
	return Number.isNaN(instant) ? iso : INSTANT_FORMAT.format(new Date(instant));
}

/**
 * The one list date, shared by every row display: the stamp the grammar
 * parsed (the card's "date parsed per the pinned filename grammar"), the
 * mtime as the honest leftover for a parse-null row.
 */
export function formatRowDate(row: { mtime: string; display: ReportNameDisplay | null }): string {
	return row.display === null ? formatMtime(row.mtime) : formatStamp(row.display.stamp);
}

/** Byte size → the `es`-reading label (`B` under 1 kB, thousands dot separate). */
export function formatSize(size: number): string {
	if (size < 1024) return `${size} B`;
	const kb = size / 1024;
	if (kb < 1024) return `${kb.toFixed(1).replace(".", ",")} kB`;
	return `${(kb / 1024).toFixed(1).replace(".", ",")} MB`;
}

/**
 * The factory the state tests build over a fresh mock; the views' singleton
 * follows from.
 */
export function createReportsState(data: AgentBIApi, authState: AuthState = auth): ReportsState {
	let rows = $state<ReportRow[]>([]);
	let loading = $state(true);
	let previewName = $state<string | null>(null);
	/**
	 * The hydrate-failure line, set ONLY inside this module's own catch —
	 * never by a caller (the view renders it; it never writes it).
	 */
	let listError = $state<string | null>(null);
	/** One fetch per name per page life — contents live through both views. */
	let contents = $state<Record<string, ReportContent>>({});
	let hydrated = false;

	/** Newest first (mtime desc); the fixtures and the server stat order agree. */
	function rowOf(report: { name: string; size: number; mtime: string }): ReportRow {
		return { ...report, display: parseReportName(report.name) };
	}

	function sortedNewestFirst(list: { name: string; size: number; mtime: string }[]): ReportRow[] {
		return [...list].sort((a, b) => {
			const instantA = Date.parse(a.mtime);
			const instantB = Date.parse(b.mtime);
			return instantB - instantA;
		}).map(rowOf);
	}

	async function refreshReports(): Promise<void> {
		try {
			rows = sortedNewestFirst(await data.getReports());
			// A successful hydrate/refresh is the truth: any stale failure
			// line goes here (fix-slice-5 pin — "cleared on success").
			listError = null;
		} catch (error) {
			// The state-owned surface (fix-slice-5 review amendment): a 401 is
			// the dialog's (the same `dialogOwnsFailure` family as chat). The
			// skeletons stop honestly (`loading` flips false in the catch),
			// then the failure keeps travelling — the same surface-and-rethrow
			// shape chat's `startNewChat` holds — so `ensureReports`' tolerant
			// catch sees ONE failure and there is never a second surface.
			if (!authState.dialogOwnsFailure()) {
				listError = error instanceof Error ? error.message : String(error);
			}
			loading = false;
			throw error;
		}
	}

	async function ensureReports(): Promise<void> {
		if (!hydrated) {
			try {
				await refreshReports();
				hydrated = true;
				loading = false;
			} catch {
				// The fix-slice-5 tolerance: the script-level `void
				// ensureReports()` sites never see the rejection, and the
				// surface is already set by `refreshReports`' catch (single
				// surface). `hydrated` stays FALSE, so the next real access —
				// a view remount, a rehydrate after a token submit — is one
				// fresh attempt.
			}
		}
	}

	const content = (name: string): ReportContent | null => contents[name] ?? null;

	/**
	 * ONE request per name per page life: the loading record is claimed
	 * synchronously before any await, so a double `ensure` (drawer + full
	 * view on the same name) cannot double-fetch; a settled `error` STAYS —
	 * the honest state, no silent retry loop.
	 */
	function ensure(name: string): Promise<void> {
		if (contents[name] !== undefined) return Promise.resolve();
		contents[name] = { status: "loading", name, markdown: null, error: null };
		return (async () => {
			try {
				const markdown = await data.getReport(name);
				contents[name] = { status: "ready", name, markdown, error: null };
				// The SAME pipeline chat prose rides: fills kick off here, the
				// rune write re-renders the slots in place as they land.
				plotCache.prime(markdown);
			} catch (error) {
				contents[name] = {
					status: "error",
					name,
					markdown: null,
					error: error instanceof Error ? error.message : String(error),
				};
			}
		})();
	}

	function openPreview(name: string): void {
		previewName = name;
		void ensure(name);
	}

	function closePreview(): void {
		previewName = null;
	}

	/**
	 * The ONE honest state reset the card permits after a credential change:
	 * the 401-poisoned names lose their settled error entries and get one
	 * fresh attempt on their next access — user-triggered, never a loop.
	 */
	function clearErrorEntries(): void {
		const survivors: Record<string, ReportContent> = {};
		for (const [name, entry] of Object.entries(contents)) {
			if (entry.status !== "error") survivors[name] = entry;
		}
		contents = survivors;
		// The open drawer is its own "next access": with the entry swept it
		// would render blank behind the dialog, so it gets its fresh attempt
		// here (a real failure settles the entry errored again — still only
		// ever one retry per token submit).
		if (previewName !== null && contents[previewName] === undefined) {
			void ensure(previewName);
		}
	}

	return {
		get rows() {
			return rows;
		},
		get loading() {
			return loading;
		},
		get previewName() {
			return previewName;
		},
		get preview() {
			const name = previewName;
			return name === null ? null : (contents[name] ?? null);
		},
		get listError() {
			return listError;
		},
		ensureReports,
		refreshReports,
		ensure,
		content,
		openPreview,
		closePreview,
		clearErrorEntries,
	};
}

/** The ONE instance the shell and the views compose through. */
export const reports = createReportsState(api, auth);
