/**
 * The SPA posture, pinned by the card's HTML-safety section: no SSR for this
 * phase — the views render only in the browser, so vite dev's SSR never
 * renders their HTML and hydration is unambiguous. Phase 3's adapter-static
 * build keeps the same posture.
 *
 * Consequence for the seam: everything `lib/api` serves either lives in the
 * module graph (mock) or will be fetched client-side once phase 2 lands; there
 * is no server-side data load to write, so no `+layout.server.ts` may ever
 * appear for this phase.
 */
export const ssr = false;
