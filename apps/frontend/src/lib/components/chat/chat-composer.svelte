<script lang="ts">
	import Button from "#lib/components/ui/button/button.svelte";
	import Textarea from "#lib/components/ui/textarea/textarea.svelte";
	import SendHorizonalIcon from "@lucide/svelte/icons/send-horizontal";
	import { chat } from "#lib/state/chat.svelte.js";

	/**
	 * The composer. Disabled appropriately, NEVER a Stop button: the server has
	 * no cancel endpoint, so a running stream plays out (the card's honesty
	 * rules) — send just stays disabled until the run settles.
	 *
	 * Draft safety (fold-in 4): the draft clears BEFORE the await so the input
	 * reads ready while the run plays — but if the send REJECTS (the init
	 * state's `createSession` call, most honestly: a secure-context UUID
	 * failure or a rejected session), the prompt is the draft's only content,
	 * so it is RESTORED on catch. The failure shows as one small inline
	 * message — no toast, no console, no fake affordance promising a retry.
	 */
	let draft = $state("");
	let sending = $state(false);
	let failure = $state<string | null>(null);

	const sendDisabled = $derived(chat.streaming || sending || draft.trim().length === 0);

	async function submit(): Promise<void> {
		const prompt = draft.trim();
		if (prompt.length === 0 || chat.streaming || sending) return;
		draft = "";
		sending = true;
		failure = null;
		try {
			await chat.send(prompt);
		} catch (error) {
			draft = prompt;
			failure = error instanceof Error ? error.message : String(error);
		} finally {
			sending = false;
		}
	}

	function onkeydown(event: KeyboardEvent): void {
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			void submit();
		}
	}
</script>

<div class="border-border bg-background border-t">
	<form
		class="mx-auto flex w-full max-w-3xl items-end gap-2 px-4 py-3 md:px-6"
		onsubmit={(event) => {
			event.preventDefault();
			void submit();
		}}
	>
		<Textarea
			class="max-h-40 flex-1"
			placeholder={chat.selectedId === null ? "Escribí tu consulta para empezar…" : "Escribí tu consulta…"}
			rows={1}
			bind:value={draft}
			onkeydown={onkeydown}
			aria-label="Consulta"
		/>
		<Button type="submit" size="icon" disabled={sendDisabled} aria-label="Enviar consulta">
			<SendHorizonalIcon />
		</Button>
	</form>
	{#if failure !== null}
		<p class="text-destructive mx-auto w-full max-w-3xl px-4 pb-2 text-xs md:px-6" role="alert">
			{failure}
		</p>
	{/if}
</div>
