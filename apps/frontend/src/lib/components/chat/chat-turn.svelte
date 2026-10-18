<script lang="ts">
	import * as Bubble from "#lib/components/ui/bubble/index.js";
	import * as Message from "#lib/components/ui/message/index.js";
	import { Spinner } from "#lib/components/ui/spinner/index.js";
	import BotIcon from "@lucide/svelte/icons/bot";
	import CircleAlertIcon from "@lucide/svelte/icons/circle-alert";
	import UserRoundIcon from "@lucide/svelte/icons/user-round";
	import ChatActivity from "./chat-activity.svelte";
	import { pickPlotZoom, type PlotImage } from "./plot-zoom.js";
	import PlotZoomDialog from "./plot-zoom-dialog.svelte";
	import { renderMarkdown } from "#lib/markdown/render.js";
	import { plotCache } from "#lib/state/plot-cache.svelte.js";
	import type { ChatTurn } from "#lib/state/chat.svelte.js";

	let { turn }: { turn: ChatTurn } = $props();

	/**
	 * Safe HTML through the pipeline ONLY — never `{@html rawMd}`. The `resolve`
	 * lookup rides the rune cache, so a fill that lands while this turn is on
	 * screen re-renders the slot in place. The derived reads ONLY the prose
	 * (and the plot cache): activity appends / status flips never re-parse it.
	 */
	const html = $derived(turn.role === "ai" ? renderMarkdown(turn.content, plotCache.resolve) : "");

	/** The plot under the click, when any: the modal's input, null = closed. */
	let zoomed: PlotImage | null = $state(null);

	/**
	 * Delegated click-to-zoom: any click on (or inside) an `img.plot-slot`
	 * opens the modal with that image's src. The picker returns the plot for
	 * an img wrapped in an anchor too, and the preventDefault here is what
	 * makes the zoom WIN over the wrapping link's navigation. The miss
	 * placeholders (`span`/`figure.plot-slot`, no image) and prose clicks
	 * pick null and are left alone.
	 */
	function onMarkdownClick(event: MouseEvent) {
		const plot = pickPlotZoom(event.target as HTMLElement | null, container ?? null);
		if (plot === null) return;
		event.preventDefault();
		zoomed = plot;
	}

	// The delegated container: the walk stops here, so clicks this handler
	// sees climb at most from the target up to this div.
	let container: HTMLElement | undefined = $state();

</script>

<Message.Root align={turn.role === "user" ? "end" : "start"}>
	<Message.Avatar>
		<div class="flex size-8 items-center justify-center bg-primary text-primary-foreground">
			{#if turn.role === "user"}
				<UserRoundIcon class="size-4 shrink-0" />
			{:else}
				<BotIcon class="size-4 shrink-0" />
			{/if}
		</div>
	</Message.Avatar>
	<Message.Content>
		{#if turn.role === "user"}
			<Bubble.Root variant="secondary" align="end">
				<Bubble.Content class="max-w-full whitespace-pre-wrap">{turn.content}</Bubble.Content>
			</Bubble.Root>
		{:else}
			{#if turn.status === "failed"}
				<Bubble.Root variant="destructive" align="start">
					<Bubble.Content class="max-w-full">
						<span class="flex items-center gap-1.5 text-sm font-medium">
							<CircleAlertIcon class="size-4 shrink-0" />
							La consulta falló
						</span>
						<p class="mt-1 text-xs leading-relaxed">{turn.error ?? "El run terminó en error."}</p>
					</Bubble.Content>
				</Bubble.Root>
			{:else if turn.content !== ""}
				<!-- a11y_no_static_element_interactions: the delegation is pointer-only —
				     the zoom affordance (cursor-zoom-in + the modal's own focusable
				     close / Escape path) is carried by the real img/button surfaces. -->
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<div
					class="prose prose-sm dark:prose-invert max-w-none min-w-0 wrap-break-word [&_img.plot-slot]:max-h-72 [&_img.plot-slot]:cursor-zoom-in"
					onclick={onMarkdownClick}
					bind:this={container}
				>
					<!-- html: the output of renderMarkdown, never the raw markdown source. -->
					{@html html}
				</div>
				<PlotZoomDialog image={zoomed} onclose={() => (zoomed = null)} />
			{/if}
			{#if turn.activity.length > 0}
				<!-- The rows persist through the terminal too — a failed turn keeps
				     its resolved rows visible under the error bubble. -->
				<ChatActivity rows={turn.activity} />
			{:else if turn.status === "streaming"}
				<p class="flex items-center gap-1.5 text-xs text-muted-foreground">
					<Spinner class="size-3" aria-label="Generando respuesta" />
					<span>Pensando…</span>
				</p>
			{/if}
		{/if}
	</Message.Content>
</Message.Root>
