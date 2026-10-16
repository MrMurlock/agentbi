import tailwindcss from '@tailwindcss/vite';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	// Dev-only topology (phase-2 card): the SPA keeps calling same-origin /api
	// (baseUrl stays relative — zero client change) and Vite forwards it to the
	// hono API server on :3000. Vite's http-proxy streams the SSE POST
	// pass-through (HTTP streaming, not WebSocket — no ws config, no CORS
	// work). Production same-origin serving is phase 3's card.
	server: {
		proxy: {
			'/api': 'http://localhost:3000'
		}
	},
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},

			// Phase-3 card (frontend-03): adapter-static SPA — `ssr = false` is
			// already pinned in `+layout.ts`, so nothing prerenders; the fallback
			// emits a root `index.html` the hono server serves as the SPA fallback
			// for path-shaped GETs. Defaults otherwise (strict stays on — with a
			// fallback registered it does not gate prerender gaps by design).
			adapter: adapter({ fallback: 'index.html' })
		})
	]
});
