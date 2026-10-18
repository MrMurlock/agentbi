<script lang="ts">
	import * as Dialog from "#lib/components/ui/dialog/index.js";
	import type { PlotImage } from "./plot-zoom.js";

	/**
	 * The plot zoom modal: the resolved plot img at a large size plus the
	 * cheap identity the picker lifted off the slot — the alt text as the
	 * title (the pipeline's default alt is "Gráfico") and the `data-plot-id`
	 * as the description when present. Escape and click-outside close by
	 * primitive default; focus management is the primitive's too. No
	 * zoom/pan controls: "bigger view" is the whole ask.
	 */
	let {
		image,
		onclose,
	}: { image: PlotImage | null; onclose: () => void } = $props();

	const title = $derived(image === null || image.alt === "" ? "Gráfico" : image.alt);
</script>

<Dialog.Root open={image !== null} onOpenChange={(open) => { if (!open) onclose(); }}>
	<Dialog.Content class="max-w-[95vw] p-4 sm:max-w-[min(95vw,60rem)]">
		<Dialog.Header class="gap-2">
			<Dialog.Title>{title}</Dialog.Title>
			{#if image !== null && image.plotId !== null}
				<Dialog.Description class="font-mono text-xs">plot:{image.plotId}</Dialog.Description>
			{:else}
				<Dialog.Description class="sr-only">{title}</Dialog.Description>
			{/if}
		</Dialog.Header>
		{#if image !== null}
			<img
				src={image.src}
				alt={image.alt}
				class="mx-auto max-h-[85vh] max-w-full rounded-xl border border-border bg-background object-contain"
			/>
		{/if}
	</Dialog.Content>
</Dialog.Root>
