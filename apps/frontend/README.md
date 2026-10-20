# AgentBI frontend

The AgentBI SPA: a chat UI over the agent server — sessions, streamed
answers, plots and reports. Built with SvelteKit (Svelte 5 runes, Tailwind 4,
`sveltejs/kit` 3, Vite 8) as a pre-rendered client-only app
(`adapter-static` configured inline in `vite.config.ts`; there is no
`svelte.config.js`, and `ssr = false` is pinned in `src/routes/+layout.ts`).

## Development

```bash
bun install
bun run dev    # vite on port 5173; /api proxies to http://localhost:3000
```

Run the backend first (`apps/server`: `bun run start`, which needs
`AGENTBI_API_TOKEN` set — use the same value in the UI's token dialog).
A dev-only mock API stands in when `localStorage.agentbi.mock = "1"` and the
view shows a test-data badge; the mock branch never runs in prod builds
(`src/lib/api/mock-flag.ts`).

## Production

```bash
bun run build    # static build into build/ — fallback: index.html
```

The output is a plain static SPA served **same-origin** by the hono server
(the server's `staticBuildDir` composition; missing build → the app's remedy
404s with the API still serving). In the deploy image the build runs
in-Docker with an immutable-assets tripwire gate (root `Dockerfile` +
`docker/check-immutable-assets.mjs`). Proxy-free same-origin means no CORS
work: every call is relative `/api`.

## Surface

- **Routes:** `/` (chat) and `/reports` (`src/routes/`).
- **Auth:** the bearer token lives in the auth state's localStorage
  (`src/lib/state/auth.svelte.ts`) and is read per call through the
  `tokenSource` seam — `src/lib/api/http.ts` attaches the
  `Authorization: Bearer` header to every call and fires the 401 hook (the
  token dialog opens idempotently) before the rejection settles.
- **Mock:** `src/lib/api/mock/` behind `src/lib/api/mock-flag.ts` — the
  decision is `import.meta.env.DEV && flag === "1"`, exact-match only.
- **No `PUBLIC_*` env vars:** the client reads no build-time configuration;
  all runtime input is the token and the relative `/api` base.

Layout conventions: `#lib/*` package imports (`package.json`), Svelte 5
runes everywhere (enforced in `vite.config.ts` outside `node_modules`),
shadcn-svelte components in `src/lib/components/`.
