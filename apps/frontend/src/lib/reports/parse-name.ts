/**
 * The pure report filename parser the views display with, per the pinned
 * grammar (card section "Report filename grammar"):
 *
 *     ^(ejecutivo|anomalias|bajo-demanda)-(?<slug>[a-z0-9-]{1,64})-(?<stamp>\d{8}T\d{6}Z)(?<n>-(?<k>[2-9]|[1-9]\d+))?\.md$
 *
 * …the same contract the server composes names over. [pointer ·
 * apps/server/src/agents/tools/report-tools.ts:53 `REPORT_CLASSES`, :55
 * `SLUG_MAX` and :211 `allocateUnique` — COPIED as constants, never imported:
 * no cross-app dependency, one grammar, two spellings of it.]
 *
 * Parse strategy (as pinned): match the LAST `-\d{8}T\d{6}Z(-N)?\.md` tail
 * of the name (with the `$` anchor, backtracking lands on the stamp-shaped
 * tail that actually carries `.md`), then match the class prefix of the
 * residue LONGEST-FIRST (`bajo-demanda` before anything shorter); the
 * remainder is the slug.
 *
 * Unambiguity rides the stated invariant: slugs are lowercase-only and the
 * stamp's uppercase `T`/`Z` can never appear in a slug, so a stamp-shaped
 * tail can only be the stamp.
 *
 * No silent mis-bisect: unknown class, missing/malformed tail, or no slug
 * residue → `parseReportName` returns `null` and the VIEW shows the raw
 * name.
 */

/**
 * The report classes the server's redactor procedures — the pinned copy of
 * `REPORT_CLASSES` with its pointer comment above.
 */
export const REPORT_CLASSES = ["ejecutivo", "anomalias", "bajo-demanda"] as const;

export type ReportClass = (typeof REPORT_CLASSES)[number];

/** The slug's hard cap, same bound the server slugifies under. */
export const SLUG_MAX = 64;

/**
 * One display of a conforming report filename. `title` is the slug
 * humanized for reading (dash → space, capitalized words — the slug already
 * lost diacritics server-side, so nothing is invented back); `stamp` stays
 * the raw `YYYYMMDDTHHMMSSZ`, the display layer formats it.
 */
export interface ReportNameDisplay {
	reportClass: ReportClass;
	title: string;
	stamp: string;
}

/**
 * The stamp tail, pinned spelling: the `-N` collision suffix follows the
 * stamp, BEFORE `.md` — `allocateUnique` appends `-2`, `-3`, … there. The
 * suffix counter is unbounded server-side, so the group accepts every
 * integer ≥ 2 (single digits via `[2-9]`, multi-digit via `[1-9]\d+`;
 * never zero-padded, never `0`/`1`).
 */
const STAMP_TAIL =
	/-(?<stamp>\d{8}T\d{6}Z)(?<n>-(?<k>[2-9]|[1-9]\d+))?\.md$/;

/**
 * The residue after the stamp tail: class + slug, the class alternation
 * ordered longest-first (`bajo-demanda` first, as the grammar's strategy
 * pins) and the slug bounded `[a-z0-9-]{1,64}` like the grammar group.
 */
const CLASS_RESIDUE = /^(?<klass>bajo-demanda|ejecutivo|anomalias)-(?<slug>[a-z0-9-]{1,64})$/;

/** The slug humanized for reading: dash → space, capitalized words. */
function humanizeTitle(slug: string): string {
	return slug
		.split("-")
		.filter((word) => word.length > 0)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");
}

/**
 * Parse one report filename per the pinned grammar. `null` is the fallback
 * for every non-conforming name — the caller renders the raw name instead,
 * never a made-up title.
 */
export function parseReportName(name: string): ReportNameDisplay | null {
	const tail = STAMP_TAIL.exec(name);
	if (tail === null) return null;
	const residue = name.slice(0, tail.index);
	const klass = CLASS_RESIDUE.exec(residue);
	if (klass === null) return null;
	const { klass: reportClass, slug } = klass.groups ?? {};
	if (reportClass === undefined || slug === undefined) return null;
	return {
		reportClass: reportClass as ReportClass,
		title: humanizeTitle(slug),
		stamp: tail.groups?.stamp ?? "",
	};
}
