/**
 * Auth composition: the ONE localStorage bearer token and the ONE token
 * dialog's rune state (phase-2 card, "Auth: one token, one dialog, one choke
 * point"; module map: "Auth state: token persistence + dialog state +
 * rehydrate registration point").
 *
 * The wiring direction is pinned against the ESM/TDZ cycle, so this module is
 * DEPENDENCY-FREE beyond storage, by contract: it imports NEITHER the chat
 * nor the reports state, NOR `#lib/api`. The rehydrate hook is a REGISTRABLE
 * callback the LAYOUT (the composition root, which already imports both
 * sides) assigns: `auth.onRehydrate = () => { void chat.ensureSessions(); … }`,
 * and `submit` re-runs it after storing a token — never this module.
 *
 * What it owns:
 * - token storage, under `AGENTBI_TOKEN`, exactly the free-form value the
 *   server's `AGENTBI_API_TOKEN` expects (the server owns the charset
 *   validation). Cleared ONLY by an empty submit (the card's storage rule);
 * - the dialog state `hidden | required | invalid`: `required` when no token
 *   existed at call time, `invalid` after a 401 with a token present. Open
 *   is IDEMPOTENT while visible — a second concurrent 401 never resets the
 *   token the user is halfway through typing;
 * - the idempotent `onUnauthorized` the fetch wrapper's 401 branch invokes
 *   BEFORE its rejection settles (the http.ts pin): the dialog state flips
 *   SYNCHRONOUSLY, so the boot catch discriminates 401-vs-other by reading
 *   `dialogOwnsFailure()`, never by parsing error messages.
 */

/** The card-pinned localStorage key. */
export const TOKEN_STORAGE_KEY = "AGENTBI_TOKEN";

/** The dialog state rune: `required` = no token at call time; `invalid` = a 401 while a token exists. */
export type AuthStatus = "hidden" | "required" | "invalid";

/** The storage seam `auth` reads and writes the token through — `localStorage` in the app, a fake in the offline suites. */
export interface TokenStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

/**
 * The readable/writable face the dialog component, the layout and (slice 4)
 * the api binding compose through. `onRehydrate` is intentionally a settable
 * instance slot, not a parameter: the layout assigns it once at boot and the
 * component's submits re-run whatever is registered.
 */
export interface AuthState {
	/** The CURRENT dialog state — `!== "hidden"` while the dialog must render. */
	readonly status: AuthStatus;
	/** The stored token, read live from storage on every access; null when none is stored. */
	readonly token: string | null;
	/**
	 * Open the dialog. Idempotent while visible: an already-open dialog keeps
	 * its state (and the user's in-progress draft in the component), so a
	 * second concurrent 401 cannot blind-side the user mid-typing.
	 */
	open(reason: "required" | "invalid"): void;
	/**
	 * TRUE while the dialog is visible — the boot catch's ONLY discriminator
	 * between a 401 (the dialog's failure: this returns true because the
	 * hook fired before the rejection settled) and any other failure (the
	 * honest inline list line). Takes NO error argument on purpose: the
	 * decision may never depend on a message's content.
	 */
	dialogOwnsFailure(): boolean;
	/**
	 * Store or clear the token and re-run the registered rehydrate hook.
	 * A non-empty value is stored verbatim (whitespace-trimmed, never
	 * charset-validated — the server's job) and the dialog closes: the fresh
	 * hydration decides whether it was actually valid. An empty value CLEARS
	 * the stored token and the dialog stays on `required` — the honest state
	 * for a token-less app. A cleared token re-runs nothing (nothing can
	 * hydrate without one); a stored one re-runs the hook EXACTLY ONCE.
	 */
	submit(token: string): void;
	/**
	 * The registrable rehydrate hook the LAYOUT owns (the staleness sweep +
	 * fresh hydration per the card). Null until registered; each successful
	 * submit invokes it once and synchronously — the app keeps running while
	 * the rehydrate settles in the background.
	 */
	onRehydrate: (() => void) | null;
	/**
	 * The 401 hook for the fetch wrapper's callback branch: flips the dialog
	 * state SYNCHRONOUSLY — `invalid` when a token exists at fire time, the
	 * honest `required` for the missing-token request, whose headerless 401
	 * is treated identically (the http.ts card pin) — and stays a side
	 * effect: state modules keep reading only `error.message`.
	 */
	onUnauthorized(): void;
}

export function createAuthState(storage: TokenStorage): AuthState {
	let status = $state<AuthStatus>("hidden");
	let onRehydrate: (() => void) | null = null;

	function open(reason: "required" | "invalid"): void {
		// Idempotent while visible: an open dialog has already claimed the
		// failure; overwriting would wipe the user's half-typed draft.
		if (status !== "hidden") return;
		status = reason;
	}

	const dialogOwnsFailure = (): boolean => status !== "hidden";

	function submit(token: string): void {
		const value = token.trim();
		if (value === "") {
			// The ONLY path that clears the stored token (the card's rule).
			storage.removeItem(TOKEN_STORAGE_KEY);
			status = "required";
			return;
		}
		storage.setItem(TOKEN_STORAGE_KEY, value);
		status = "hidden"; // closed optimistically; a failing rehydrate reopens honestly
		onRehydrate?.();
	}

	function onUnauthorized(): void {
		// Synchronous state flip, decided by token presence at fire time —
		// never by parsing the rejection (which carries no auth semantics the
		// dialog can use beyond "401 happened").
		if (storage.getItem(TOKEN_STORAGE_KEY) !== null) open("invalid");
		else open("required");
	}

	return {
		get status() {
			return status;
		},
		get token() {
			return storage.getItem(TOKEN_STORAGE_KEY);
		},
		open,
		dialogOwnsFailure,
		submit,
		get onRehydrate() {
			return onRehydrate;
		},
		set onRehydrate(hook: (() => void) | null) {
			onRehydrate = hook;
		},
		onUnauthorized,
	};
}

/** The `localStorage` seam itself — accessed per call, so importing this module costs nothing. */
const localStorageStorage: TokenStorage = {
	getItem: (key) => localStorage.getItem(key),
	setItem: (key, value) => localStorage.setItem(key, value),
	removeItem: (key) => localStorage.removeItem(key),
};

/** The ONE instance the dialog and the layout compose through. */
export const auth = createAuthState(localStorageStorage);

/**
 * The wrapper-facing named export the api binding (slice 4) passes as the
 * fetch wrapper's `onUnauthorized`: one function, module-scoped, idempotent
 * behind `open` — registered once, never re-registered per call.
 */
export const onUnauthorized = (): void => auth.onUnauthorized();
