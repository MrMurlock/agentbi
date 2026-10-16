<script lang="ts">
	import "./layout.css";
	import { ModeWatcher } from "mode-watcher";
	import * as Sidebar from "#lib/components/ui/sidebar/index.js";
	import AppSidebar from "#lib/components/app-sidebar.svelte";
	import TokenDialog from "#lib/components/token-dialog.svelte";
	import favicon from "#lib/assets/favicon.svg";
	import { chat } from "#lib/state/chat.svelte.js";
	import { reports } from "#lib/state/reports.svelte.js";
	import { auth } from "#lib/state/auth.svelte.js";
	import { usingMockApi } from "#lib/api/index.js";
	import type { LayoutProps } from "./$types";

	let { children }: LayoutProps = $props();

	/**
	 * One honest attempt at the session list, shared by the boot and the
	 * rehydrate hook: a 401 already opened the auth dialog (the wrapper's
	 * `onUnauthorized` fires BEFORE the rejection settles), so the catch
	 * discriminates 401-vs-other by the dialog's state — NEVER by parsing
	 * messages — and leaves the failure to the dialog. Any other failure
	 * (server down) becomes the honest inline line where the sidebar list
	 * lives: silence and empty-shell are both dishonest.
	 */
	async function ensureSessionList(): Promise<void> {
		try {
			await chat.ensureSessions();
		} catch (error) {
			if (auth.dialogOwnsFailure()) return;
			const detail = error instanceof Error ? error.message : String(error);
			chat.listError = `No se pudo cargar la lista de conversaciones: ${detail}`;
		}
	}

	/**
	 * The report list's fresh attempt. `ensureReports` never rejects — its
	 * own state-owned catch surfaces the failure as `reports.listError`
	 * (rendered by reports-list.svelte) and leaves `hydrated` false, so the
	 * view's next access is one fresh attempt. Nothing to catch here.
	 */
	async function ensureReportList(): Promise<void> {
		await reports.ensureReports();
	}

	/**
	 * The rehydrate hook the auth module re-runs after a token submit (the
	 * layout is the composition root: it already imports both sides, so this
	 * registration is what keeps `auth.svelte.ts` dependency-free — no
	 * ESM/TDZ cycle through the state modules). Beyond hydration it applies
	 * ONE staleness sweep, never a loop: the settled 401-poisoned report
	 * entries are forgotten (their next access re-fetches) and the boot
	 * failure line is cleared before the fresh attempt can re-set it.
	 */
	function rehydrate(): void {
		chat.listError = null;
		reports.clearErrorEntries();
		void ensureSessionList();
		void ensureReportList();
	}

	// The SPA boots client-side only (ssr = false): the session list hydrates
	// once here, before any view asks for rows — with the REAL client this is
	// the first-boot moment that honestly opens the token dialog when no
	// credential exists (or the inline line when the server is just down).
	$effect(() => {
		auth.onRehydrate = rehydrate;
		void ensureSessionList();
	});
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

<ModeWatcher />

<Sidebar.Provider>
	<AppSidebar />
	<!-- The chat/reports views fill the rest of the viewport; `min-w-0` lets
		prose/plot content shrink inside the flex row instead of overflowing. -->
	<main class="flex min-h-svh min-w-0 flex-1 flex-col">
		{@render children()}
	</main>
</Sidebar.Provider>

<!-- The ONE auth surface, mounted exactly once: state-driven, so 401s from
	any seam call anywhere (boot, a mid-select, a report fetch) open it. -->
<TokenDialog />

{#if usingMockApi}
	<!-- The card-pinned honesty chrome: while the DEV `agentbi.mock` flag fills
		the seam with the phase-1 mock, the shell NAMES it — which data you are
		looking at is always known. The boolean is the binding's own one-shot
		decision (`usingMockApi` in src/lib/api/index.ts), never a second read
		of the flag that could disagree with the constructed client. -->
	<div
		class="fixed top-3 right-3 z-50 rounded-md border border-amber-600/40 bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-400"
		title="La app corre sobre datos de prueba (mock). Quita la entrada agentbi.mock de localStorage para volver al cliente real."
	>
		datos de prueba
	</div>
{/if}
