/**
 * The ONE composition point of the data seam. Everything in the view/state
 * layers imports the app's data through this module and nothing else:
 *
 * 	import { api } from "#lib/api/index.js";
 *
 * Phase 2 performs the card-pinned HARD SWAP: `AgentBIApi` is filled by the
 * real client (the six REST methods over `rest.ts` + `sendPrompt` over
 * `sse.ts`, both behind ONE shared `http.ts` wrapper), and the phase-1 mock
 * survives as a DEV-only demo capability behind an explicit localStorage
 * flag. Nothing in the view or state layers changes at the swap — none of
 * them imports a client module or the mock directly.
 *
 * The binding is STATIC (no async init ripple through the state modules):
 * both fillings are statically imported, the decision runs synchronously at
 * module init (`mock-flag.ts`, unit-pinned) and exactly one of them is
 * constructed. The mock branch executes only when the decision is true —
 * in a PROD build `import.meta.env.DEV` compiles to `false`, so the mock is
 * never constructed there; the static import of it stays because the
 * binding must be synchronous (the card records the async/dynamic binding
 * alternative as rejected) and the mock stays the state tests' harness.
 *
 * Wiring direction (the card's DAG pin): this module MAY import `auth` — the
 * token here is read live through the auth state's storage seam, and the
 * wrapper's `onUnauthorized` is the module-scoped idempotent hook auth already
 * exports. `auth.svelte.ts` imports NEITHER this module nor chat/reports: the
 * cycle `api/index → auth → chat → api/index` never closes (TDZ-safe), and the
 * layout stays the composition root that registers the rehydrate hook.
 *
 * `usingMockApi` is exported for the shell's honesty chrome: the layout badge
 * names mockup data when (and only when) THIS decision built the mock —
 * one computation, one reading of the flag, never a second guess.
 */

import { auth, onUnauthorized } from "../state/auth.svelte.js";
import { createHttp } from "./http.js";
import { MOCK_FLAG_STORAGE_KEY, mockApiEnabled } from "./mock-flag.js";
import { createMockApi } from "./mock/mock-api.js";
import { createRestApi } from "./rest.js";
import { createSseApi } from "./sse.js";
import type { AgentBIApi } from "./types.js";

/** The fetch wrapper the two real halves share: bearer attach, `{error}` parse, status mapping, 401 hook. */
const http = createHttp({ tokenSource: () => auth.token, onUnauthorized });

/** The real filling: the full `AgentBIApi` face, composed from the two client halves over the one wrapper. */
function createRealApi(): AgentBIApi {
	return { ...createRestApi({ http }), ...createSseApi({ http }) };
}

/**
 * The decision, read once at module init: the DEV gate and the explicit
 * `agentbi.mock` flag (unit-pinned in `mock-flag.ts`). The reads degrade
 * gracefully outside a browser bundle: the bun-test module graph reaches
 * this module (the state tests import the state modules → `api/index`),
 * where there is no Vite env injection and no `localStorage` — there the
 * decision is simply the real client, the honest default. In every real
 * Vite context (dev and prod client) both operands exist and the guarded
 * reads are plain identity.
 */
const isDev: boolean = typeof import.meta.env !== "undefined" && import.meta.env.DEV;
const mockFlag: string | null = typeof localStorage !== "undefined" ? localStorage.getItem(MOCK_FLAG_STORAGE_KEY) : null;

export const usingMockApi: boolean = mockApiEnabled(isDev, mockFlag);

export const api: AgentBIApi = usingMockApi ? createMockApi() : createRealApi();
