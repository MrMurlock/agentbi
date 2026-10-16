<script lang="ts">
	import * as Bubble from "#lib/components/ui/bubble/index.js";
	import * as Message from "#lib/components/ui/message/index.js";
	import { Spinner } from "#lib/components/ui/spinner/index.js";
	import BotIcon from "@lucide/svelte/icons/bot";
	import CircleAlertIcon from "@lucide/svelte/icons/circle-alert";
	import UserRoundIcon from "@lucide/svelte/icons/user-round";
	import ChatActivity from "./chat-activity.svelte";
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
			{#if turn.reasoning}
				<!-- Reasoning: muted, NON-collapsible, height-bounded so it cannot
				     dominate the turn; rendered only when deltas exist and it
				     persists into the completed turn. -->
				<div class="max-h-44 max-w-full overflow-y-auto rounded-md bg-muted/60 px-3 py-2">
					<p class="text-xs leading-relaxed text-muted-foreground italic whitespace-pre-wrap">{turn.reasoning}</p>
				</div>
			{/if}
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
				<div class="prose prose-sm dark:prose-invert max-w-none min-w-0 wrap-break-word [&_img.plot-slot]:max-h-72">
					<!-- html: the output of renderMarkdown, never the raw markdown source. -->
					{@html html}
				</div>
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
