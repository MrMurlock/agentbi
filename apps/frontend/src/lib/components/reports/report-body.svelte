<script lang="ts">
	import { renderMarkdown } from "#lib/markdown/render.js";
	import { plotCache } from "#lib/state/plot-cache.svelte.js";
	import type { ReportContent } from "#lib/state/reports.svelte.js";
	import { Skeleton } from "#lib/components/ui/skeleton/index.js";
	import * as Empty from "#lib/components/ui/empty/index.js";
	import FileXIcon from "@lucide/svelte/icons/file-x";

	/**
	 * The ONE markdown body both report views render: the preview drawer and
	 * the full view share this component, so the prose, the loading and the
	 * honest not-found state can never drift apart. A null content is the
	 * state module's not-yet-claimed name — it rides the same loading skeleton.
	 */
	let { content }: { content: ReportContent | null } = $props();

	/**
	 * Safe HTML through the pipeline ONLY — never `{@html rawMd}`. The
	 * `resolve` lookup rides the rune plot cache, so a fill that lands while
	 * the body is on screen upgrades its slots in place.
	 */
	const html = $derived(
		content?.status === "ready" && content.markdown !== null
			? renderMarkdown(content.markdown, plotCache.resolve)
			: "",
	);

	/** The skeleton's line rhythm — a document falls like a document. */
	const LINES = [68, 94, 82, 100, 55, 90, 76];
</script>

{#if content === null || content.status === "loading"}
	<div class="flex flex-col gap-3">
		<Skeleton class="h-6 w-2/5" />
		{#each LINES as width (width)}
			<Skeleton class="h-4" style={`width: ${width}%`} />
		{/each}
	</div>
{:else if content.status === "error"}
	<Empty.Root class="h-full border-none">
		<Empty.Header>
			<Empty.Media variant="icon">
				<FileXIcon />
			</Empty.Media>
			<Empty.Title>No se pudo abrir el reporte</Empty.Title>
			<Empty.Description>
				«{content.name}» no existe o ya no está disponible.
			</Empty.Description>
		</Empty.Header>
	</Empty.Root>
{:else if content.markdown !== null}
	<div class="prose prose-sm dark:prose-invert max-w-none min-w-0 break-words [&_img.plot-slot]:max-h-72">
		<!-- html: the output of renderMarkdown, never the raw markdown source. -->
		{@html html}
	</div>
{/if}
