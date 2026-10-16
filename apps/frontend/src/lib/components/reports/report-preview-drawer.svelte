<script lang="ts">
	import { Button } from "#lib/components/ui/button/index.js";
	import * as Sheet from "#lib/components/ui/sheet/index.js";
	import EyeIcon from "@lucide/svelte/icons/eye";
	import {
		reports,
		formatSize,
		formatRowDate,
		type ReportRow,
	} from "#lib/state/reports.svelte.js";
	import ReportBody from "./report-body.svelte";
	import ClassBadge from "./class-badge.svelte";

	/** The caller owns the "ver completo" navigation; the drawer only asks. */
	let { onFull }: { onFull: (name: string) => void } = $props();

	/** The drawer is open exactly while the state module holds a preview name. */
	const open = $derived(reports.previewName !== null);

	/** Snapshot the open name once — the row's display (badge/title/date) rides the loaded list. */
	const previewName = $derived(reports.previewName);
	const row = $derived(
		previewName === null ? null : (reports.rows.find((candidate) => candidate.name === previewName) ?? null),
	);
	const preview = $derived(reports.preview);

	/** The same display derivation as the list rows, from the loaded row when the list is there. */
	function dateOf(row: ReportRow | null): string {
		return row === null ? "" : formatRowDate(row);
	}
</script>

<Sheet.Root {open} onOpenChange={(value) => (value ? undefined : reports.closePreview())}>
	<Sheet.Content class="flex max-h-full flex-col p-0 sm:max-w-md">
		<Sheet.Header class="gap-1 border-b p-4">
			<Sheet.Title class="min-w-0 flex items-center gap-2 text-base leading-tight">
				<span>
					{#if row?.display}
						{row.display.title}
					{:else}
						{previewName}
					{/if}
				</span>
				{#if row !== null}
					<ClassBadge display={row.display} />
				{/if}
			</Sheet.Title>
			<Sheet.Description class="text-xs">
				{#if previewName === null}
					No hay reporte seleccionado.
				{:else}
					{previewName}
					{#if row !== null}
						· {dateOf(row)} · {formatSize(row.size)}
					{/if}
				{/if}
			</Sheet.Description>
		</Sheet.Header>
		<div class="min-h-0 flex-1 overflow-y-auto px-4 py-4">
			{#if previewName !== null && preview !== null}
				<ReportBody content={preview} />
			{:else if previewName !== null}
				<p class="font-mono text-xs text-muted-foreground">{previewName}</p>
			{/if}
		</div>
		<Sheet.Footer class="border-t p-4">
			{#if previewName !== null}
				<Button variant="outline" size="sm" onclick={() => onFull(previewName)}>
					<EyeIcon data-icon="inline-start" />
					Ver completo
				</Button>
			{/if}
		</Sheet.Footer>
	</Sheet.Content>
</Sheet.Root>
