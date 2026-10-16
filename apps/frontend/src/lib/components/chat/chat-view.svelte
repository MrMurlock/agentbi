<script lang="ts">
	import { chat } from "#lib/state/chat.svelte.js";
	import ChatComposer from "./chat-composer.svelte";
	import ChatEmpty from "./chat-empty.svelte";
	import ChatThread from "./chat-thread.svelte";

	/**
	 * The workspace composition: the init-chat hero when there is nothing to
	 * render yet (nothing selected, or a fresh chat), the thread otherwise.
	 * The composer rides BELOW both — the card's init scenario has it visible
	 * in the empty state.
	 */
	const hasContent = $derived(chat.turns.length > 0);
</script>

<div class="flex h-full min-h-0 flex-1 flex-col">
	<div class="flex min-h-0 flex-1 flex-col">
		{#if hasContent}
			<ChatThread />
		{:else}
			<ChatEmpty />
		{/if}
	</div>
	<ChatComposer />
</div>
