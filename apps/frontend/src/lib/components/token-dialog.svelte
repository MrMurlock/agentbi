<script lang="ts">
	import * as Dialog from "#lib/components/ui/dialog/index.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import { Input } from "#lib/components/ui/input/index.js";
	import { Label } from "#lib/components/ui/label/index.js";
	import { auth } from "#lib/state/auth.svelte.js";

	/**
	 * The ONE auth surface (the phase-2 card): a password-ish input over the
	 * `auth` rune state — `required` asks for a token when none exists, and
	 * `invalid` says the stored one was rejected (401). No trigger, no close
	 * affordance: the dialog is state-driven from anywhere in the app (a 401
	 * mid-select reopens it too) and never lies closed while the app has no
	 * usable credential — the shell behind it is otherwise an empty frame.
	 */
	let draft = $state("");

	const open = $derived(auth.status !== "hidden");

	function submit(event: SubmitEvent): void {
		event.preventDefault();
		auth.submit(draft);
		draft = ""; // stored or cleared: the draft has nowhere to stay
	}
</script>

<!-- Controlled from the state module only; the dialog is not dismissable. -->
<Dialog.Root {open} onOpenChange={() => undefined}>
	<Dialog.Content
		class="sm:max-w-sm"
		showCloseButton={false}
		onEscapeKeydown={(event) => event.preventDefault()}
		onInteractOutside={(event) => event.preventDefault()}
	>
		<Dialog.Header>
			<Dialog.Title>
				{#if auth.status === "invalid"}Token inválido{:else}Token requerido{/if}
			</Dialog.Title>
			<Dialog.Description>
				{#if auth.status === "invalid"}
					El servidor rechazó el token guardado (401). Pégalo de nuevo: al guardar, la app vuelve a cargar las listas.
				{:else}
					Pega el token del servidor (AGENTBI_API_TOKEN) para cargar las conversaciones y los reportes.
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		<form class="flex flex-col gap-4" onsubmit={submit}>
			<div class="flex flex-col gap-2">
				<Label for="auth-token">Token del servidor</Label>
				<Input
					id="auth-token"
					type="password"
					autocomplete="off"
					spellcheck="false"
					bind:value={draft}
				/>
			</div>
			<Button type="submit">Conectar</Button>
		</form>
	</Dialog.Content>
</Dialog.Root>
