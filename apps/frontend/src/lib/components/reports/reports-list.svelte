<script lang="ts">
	import { goto } from "$app/navigation";
	import { Button } from "#lib/components/ui/button/index.js";
	import * as Empty from "#lib/components/ui/empty/index.js";
	import { Skeleton } from "#lib/components/ui/skeleton/index.js";
	import FileBarChartIcon from "@lucide/svelte/icons/file-chart-column";
	import EyeIcon from "@lucide/svelte/icons/eye";
	import FileTextIcon from "@lucide/svelte/icons/file-text";
	import { reports, formatSize, formatRowDate } from "#lib/state/reports.svelte.js";
	import ReportPreviewDrawer from "./report-preview-drawer.svelte";
	import ClassBadge from "./class-badge.svelte";

	// The list hydrates once; the shell mounts before any view asks for rows.
	$effect(() => {
		void reports.ensureReports();
	});

	function openFull(name: string): void {
		reports.closePreview();
		void goto(`/reports/${encodeURIComponent(name)}`);
	}
</script>

<!--
	The global reports area, per the card slice 3: list rows (badge, humanized
	title, date, size), a preview drawer on click and a "ver completo"
	affordance into the full view. The look rides the app's luma/zinc theme.
-->
<div class="h-full overflow-y-auto">
	<div class="mx-auto flex w-full max-w-3xl flex-col px-6 py-8">
		<div class="flex items-center gap-3">
			<span class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted">
				<FileTextIcon class="size-5 text-muted-foreground" />
			</span>
			<div class="min-w-0">
				<h1 class="text-lg leading-tight font-semibold">Reportes</h1>
				<p class="text-xs text-muted-foreground">
					El listado global de reportes generados por el agente, con su vista previa y vista completa.
				</p>
			</div>
		</div>

		{#if reports.loading}
			<div class="mt-6 flex flex-col gap-3">
				{#each [0, 1, 2, 3] as index (index)}
					<div class="flex items-center gap-3 rounded-xl border p-4">
						<Skeleton class="size-5 rounded-3xl" />
						<div class="flex min-w-0 flex-col gap-2">
							<Skeleton class="h-4 w-64" />
							<Skeleton class="h-3 w-40" />
						</div>
					</div>
				{/each}
			</div>
		{:else if reports.listError !== null}
			<!-- The fix-slice-5 honest line, template-only: the state's OWN catch set
				`listError` and flipped `loading` false (the skeletons above stop); the
				401 case is the dialog's instead and never renders here. Same visual
				family as the sidebar's failure lines. -->
			<p class="text-destructive mt-6 text-xs" role="alert">
				No se pudo cargar la lista de reportes: {reports.listError}
			</p>
		{:else if reports.rows.length === 0}
			<Empty.Root class="mt-6 border-none">
				<Empty.Header>
					<Empty.Media variant="icon">
						<FileBarChartIcon />
					</Empty.Media>
					<Empty.Title>Aún no hay reportes</Empty.Title>
					<Empty.Description>
						Los reportes que el agente redacte aparecerán aquí, con su vista previa y su vista completa.
					</Empty.Description>
				</Empty.Header>
			</Empty.Root>
		{:else}
			<ul class="mt-6 flex flex-col gap-3">
				{#each reports.rows as row (row.name)}
					<li class="group flex items-center gap-4 rounded-xl border p-4 transition-colors hover:bg-accent/40">
						<button
							type="button"
							class="flex min-w-0 flex-1 cursor-pointer flex-col items-start gap-1 text-left"
							onclick={() => reports.openPreview(row.name)}
						>
							<span class="flex items-center gap-2">
								<span class="min-w-0 text-sm leading-tight font-medium">{row.display?.title ?? row.name}</span>
								<ClassBadge display={row.display} />
							</span>
							<span class="text-xs text-muted-foreground">
								{formatRowDate(row)} · {formatSize(row.size)}
							</span>
						</button>
						<Button variant="ghost" size="sm" onclick={() => openFull(row.name)}>
							<EyeIcon data-icon="inline-start" />
							Ver completo
						</Button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
	<ReportPreviewDrawer onFull={openFull} />
</div>
