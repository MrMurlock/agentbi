<script lang="ts">
	import * as ScrollArea from "#lib/components/ui/scroll-area/index.js";
	import { chat } from "#lib/state/chat.svelte.js";
	import ChatTurn from "./chat-turn.svelte";

	/**
	 * The thread scroll viewport, kept pinned to the newest turn: the rune
	 * reads (turn count, last turn's content/reasoning/activity rows) are the
	 * effect's dependencies, so every streamed delta AND every activity append
	 * or status flip re-pins the scroll.
	 */
	let viewportRef = $state<HTMLElement | null>(null);

	$effect(() => {
		const last = chat.turns[chat.turns.length - 1];
		void chat.turns.length;
		void last?.content.length;
		void last?.reasoning?.length;
		void last?.activity.length;
		void last?.activity.at(-1)?.status;
		viewportRef?.scrollTo({ top: viewportRef.scrollHeight });
	});
</script>

<ScrollArea.Root class="min-h-0 flex-1" bind:viewportRef>
	<div class="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 md:px-6">
		{#each chat.turns as turn, index (index)}
			<ChatTurn {turn} />
		{/each}
	</div>
</ScrollArea.Root>
