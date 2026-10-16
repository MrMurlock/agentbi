/**
 * The ONE fetch wrapper behind every REST (and, from slice 3, SSE) seam call.
 * It exists to keep the bearer token and the server's `{error}` dialect OUT of
 * every call site, exactly as the phase-2 card pins it:
 *
 * - attaches `Authorization: Bearer <token>` read live from the `tokenSource`
 *   seam (the auth state's localStorage — read per call, never cached in a
 *   module, so a token submit takes effect on the next call with no wiring);
 * - on non-ok statuses, parses the `{error: string}` JSON body the whole API
 *   speaks and surfaces it as the rejection's `message`; when the body is not
 *   that dialect (an empty body, a proxy HTML page) an honest per-status
 *   fallback line stands in;
 * - invokes `onUnauthorized()` SYNCHRONOUSLY in the 401 branch, BEFORE the
 *   plain rejection settles — the card-pinned ordering that lets the boot
 *   catch discriminate by the dialog's state instead of parsing messages;
 *   `onUnauthorized` is a side effect, never an error type (the seam contract:
 *   consumers read only `error.message`).
 * - network failures (`fetchFn` itself rejects) become one honest "could not
 *   reach the server" transport rejection.
 * - malformed-token backstop (fix-slice-5 review amendment 3): header
 *   construction is INSIDE the wrapper's protection — a token the `Headers`
 *   API rejects (an interior CR/LF, a line-wrapped paste) throws before any
 *   request exists, so no 401 is ever seen and the dialog could never reopen
 *   on that page life. The throw claims the dialog (the same idempotent
 *   hook) and rejects honestly. NO client-side token sanitation: the server
 *   validates the charset; the client never re-forms user input.
 *
 * Statuses map honestly per the card's table: 401 → hook + plain rejection;
 * 404/409 → the server's own message; 5xx/network → a plain transport
 * rejection. Nothing here invents content: what the server said travels
 * verbatim; what it did not say is named as a status line.
 *
 * Only same-origin `/api` paths flow through this module (the card: `baseUrl`
 * defaults to "/api", phase-3 same-origin, no CORS work) — so the header is
 * attached on every call it composes; no other origin is ever requested here.
 */

export class HttpFailure extends Error {
	/** The HTTP status when the failure was one; `undefined` for transport failures. */
	readonly status: number | undefined;

	constructor(message: string, status?: number) {
		super(message);
		this.name = "HttpFailure";
		this.status = status;
	}
}

/** Type guard over the wrapper's own rejections — `rest.ts` reads `status` for the plots 404 mapping. */
export function isHttpFailure(error: unknown): error is HttpFailure {
	return error instanceof HttpFailure;
}

export interface HttpOptions {
	/** Injected for the fake-fetch suites; production leaves the default (`globalThis.fetch`). */
	fetchFn?: typeof fetch;
	/** The token seam: the CURRENT bearer token at call time, or null when none is stored. */
	tokenSource: () => string | null;
	/** The 401 side effect (the auth dialog opens idempotently behind it) — fired before the rejection settles. */
	onUnauthorized: () => void;
	/** The same-origin API base; default "/api". */
	baseUrl?: string;
}

export interface Http {
	/**
	 * One seam call: the joined URL, the bearer header, then either the ok
	 * Response — whose body the caller reads in its own dialect — or a
	 * rejection with the parsed `{error}` message / the honest fallback.
	 * A token the `Headers` API itself rejects never crashes past here: it
	 * claims the dialog and rejects honestly (the backstop above).
	 */
	request(path: string, init?: RequestInit): Promise<Response>;
}

/** Honest stand-ins, ONLY when the body is not the `{error}` dialect. Client-composed copy stays Spanish, like every client-owned surface. */
const FALLBACK_MESSAGES: Record<number, string> = {
	400: "Solicitud inválida (400).",
	401: "Token inválido o ausente (401).",
	403: "Acceso denegado (403).",
	404: "No encontrado (404).",
	409: "Conflicto (409).",
};

function fallbackMessage(status: number): string {
	const known = FALLBACK_MESSAGES[status];
	if (known !== undefined) return known;
	if (status >= 500) return `Error del servidor (${status}).`;
	return `Error HTTP ${status}.`;
}

/**
 * The malformed-token backstop's honest line (fix-slice-5 review amendment 3):
 * NAMES the cause and the only surface that can fix it — no invented status,
 * no sanitation of the stored value.
 */
const BAD_TOKEN_MESSAGE =
	"El token guardado no pudo usarse para el encabezado de autorización. Pégalo de nuevo en el diálogo.";

/**
 * The rejection message from the response's body dialect. The 401 case alone
 * does not wait for this read — its hook has fired already.
 */
async function errorMessage(response: Response): Promise<string> {
	try {
		const parsed: unknown = JSON.parse(await response.text());
		const error = parsed !== null && typeof parsed === "object" ? (parsed as { error?: unknown }).error : undefined;
		if (typeof error === "string" && error.length > 0) return error;
	} catch {
		// Not the `{error}` JSON dialect (empty body / HTML error page) — fall through to the status line.
	}
	return fallbackMessage(response.status);
}

export function createHttp(options: HttpOptions): Http {
	const baseUrl = options.baseUrl ?? "/api";
	const fetchFn = options.fetchFn ?? globalThis.fetch;

	const request = async (path: string, init?: RequestInit): Promise<Response> => {
		const url = `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
		// Header construction INSIDE the wrapper's protection (review
		// amendment 3): a token the Headers API rejects — an interior CR/LF
		// from a line-wrapped paste — throws SYNCHRONOUSLY here, before any
		// request exists, so no 401 is ever seen and the dialog could never
		// reopen on that page life. The throw claims the dialog (the same
		// idempotent hook the 401 branch fires) and rejects honestly — an
		// `async` body, so the throw is a rejection, never a bare crash.
		let headers: Headers;
		try {
			headers = new Headers(init?.headers);
			const token = options.tokenSource();
			if (token !== null) {
				headers.set("Authorization", `Bearer ${token}`);
			}
		} catch {
			options.onUnauthorized();
			throw new HttpFailure(BAD_TOKEN_MESSAGE);
		}
		// A call attempted with no token stored is treated IDENTICALLY, not
		// specially: the headerless request meets the server's bearer guard,
		// whose 401 lands in the same branch below.
		return fetchFn(url, { ...init, headers })
			.then(async (response) => {
				if (response.ok) return response;
				if (response.status === 401) {
					// The card-pinned ordering: the hook fires BEFORE the plain
					// rejection settles — synchronously, before any body read.
					options.onUnauthorized();
				}
				throw new HttpFailure(await errorMessage(response), response.status);
			})
			.catch((error: unknown) => {
				if (error instanceof HttpFailure) throw error;
				// Transport failure — the fetch itself could not complete (server
				// down, DNS, abort): plainly rejected under one honest line.
				throw new HttpFailure("No se pudo contactar el servidor.");
			});
	};

	return { request };
}
