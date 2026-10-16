<script lang="ts">
	import ChatView from "#lib/components/chat/chat-view.svelte";
</script>

<!--
	The chat workspace (thread / init-chat + composer) over the chat state
	module — this page owns no data logic; every scenario renders through
	`lib/state/chat.svelte.ts` and the markdown pipeline.
-->
<ChatView />
