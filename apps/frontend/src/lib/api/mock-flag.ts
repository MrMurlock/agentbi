/**
 * The binding's decision logic, pure and dependency-free so the offline suite
 * can pin it exactly as the phase-2 card pinned the switch ("import.meta.env
 * DEV && flag === \"1\""): the mock is available ONLY in DEV builds AND behind
 * the explicit `agentbi.mock` localStorage flag. A PROD build never executes
 * the mock branch even if the flag somehow arrives there, and a DEV app
 * without the flag stays fully real.
 *
 * The runtime READS (env check, localStorage) live in the binding
 * (`index.ts`) — this module only decides, so it imports no Vite-ism and no
 * storage seam.
 */

/** The card-pinned localStorage key spelling. */
export const MOCK_FLAG_STORAGE_KEY = "agentbi.mock";

/**
 * The sole decision the two-client binding composes from: `true` → the
 * phase-1 mock fills the seam (with the honest shell badge naming it),
 * `false` → the real client. The flag comparison is exact: any value other
 * than `"1"` is off — there is no truthy guessing, so `agentbi.mock = ""`
 * (the leftover of a sloppy clear) cannot re-enable mockups.
 */
export function mockApiEnabled(isDev: boolean, flagValue: string | null): boolean {
	return isDev && flagValue === "1";
}
