<script lang="ts">
	import { Badge } from "#lib/components/ui/badge/index.js";
	import { Spinner } from "#lib/components/ui/spinner/index.js";
	import CheckIcon from "@lucide/svelte/icons/check";
	import CircleAlertIcon from "@lucide/svelte/icons/circle-alert";
	import CircleSlashIcon from "@lucide/svelte/icons/circle-slash";
	import ChevronRightIcon from "@lucide/svelte/icons/chevron-right";
	import type { ActivityRow } from "#lib/state/chat.svelte.js";

	let { rows }: { rows: ActivityRow[] } = $props();

	/**
	 * The honest row copy, straight from the envelope (module map: "Chat
	 * views · activity surface"). `interrupted` NEVER says the tool failed —
	 * the stream died, the result is unknown (card stream-death pin).
	 */
	function labelFor(row: ActivityRow): string {
		if (row.status === "interrupted") return "El stream se cortó";
		if (row.kind === "tool") {
			if (row.status === "running") return `Ejecutando ${row.name}…`;
			return row.status === "ok" ? `Usó ${row.name}` : `Falló ${row.name}`;
		}
		if (row.status === "running") return `Consultando ${row.name}…`;
		return row.status === "ok" ? `Consultó ${row.name}` : `Falló ${row.name}`;
	}
</script>

<!--
	The per-event activity surface: rows render in the array's order, so DOM
	order IS event order (strict arrival, no re-grouping). The keyed each keeps
	every row's DOM node stable across status flips — tool rows on `callId`,
	subagent rows on the client-minted arrival identity. It shows for in-flight
	AND completed turns (rows persist across the terminal).
-->
<ul class="flex max-w-full flex-col gap-1.5">
	{#each rows as row (row.key)}
		<li class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs leading-relaxed text-muted-foreground">
			{#if row.status === "running"}
				<Spinner class="size-3" aria-label="Ejecutando" />
			{:else if row.status === "ok"}
				<CheckIcon class="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
			{:else if row.status === "error"}
				<CircleAlertIcon class="size-3.5 shrink-0 text-destructive" />
			{:else}
				<!-- interrupted: the UNKNOWN result gets its own styling / icon. -->
				<CircleSlashIcon class="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
			{/if}
			<span class="min-w-0 truncate">{labelFor(row)}</span>
			{#if row.kind === "tool"}
				<Badge variant="ghost" class="border border-border/60 px-1.5 py-0 text-[10px] font-normal">{row.emitter}</Badge>
				{#if row.input !== null}
					<!-- The input ONLY as the envelope's compacted one-liner, collapsed by default. -->
					<details class="group min-w-0 max-w-full [&_summary::-webkit-details-marker]:hidden">
						<summary class="flex cursor-pointer items-center gap-0.5 truncate underline decoration-dotted underline-offset-2">
							<ChevronRightIcon class="size-3 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
							entrada
						</summary>
						<code class="mt-1 block max-w-full overflow-x-auto rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] whitespace-pre">{row.input}</code>
					</details>
				{/if}
			{/if}
		</li>
	{/each}
</ul>
