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

	/**
	 * One emitter group: the tool rounds AND the delegations of one subagent,
	 * keyed by the envelope's emitter spelling (`domain-<id>` | `redactor` |
	 * `root`). Tool rows carry the emitter themselves; a delegation row has
	 * only the subagent's name — which IS that spelling — so it lands in the
	 * same group as the tools the delegation emitted.
	 */
	function groupKeyFor(row: ActivityRow): string {
		return row.kind === "tool" ? row.emitter : row.name;
	}

	/**
	 * The groups in FIRST-APPEARANCE order (strict arrival, no regrouping): a
	 * group is minted by its first row in the array and later rows append, so
	 * DOM order stays event order once grouped too.
	 */
	const groups = $derived.by(() => {
		const byEmitter = new Map<string, ActivityRow[]>();
		for (const row of rows) {
			const key = groupKeyFor(row);
			const group = byEmitter.get(key);
			if (group !== undefined) {
				group.push(row);
			} else {
				byEmitter.set(key, [row]);
			}
		}
		return byEmitter;
	});

	const anyFailed = (groupRows: ActivityRow[]): boolean => groupRows.some((row) => row.status === "error");
</script>

<!--
	The per-event activity surface, grouped by emitter: each subagent (the
	`root` orchestrator included) is ONE collapsible `<details>` group — the
	codebase's existing expandable native primitive (no collapsible component
	is mounted in this app). Groups render in first-appearance order, so DOM
	order still tracks event arrival. Within a group, a keyed each keeps every
	row's DOM node stable across status flips — tool rows on `callId`,
	subagent rows on the client-minted arrival identity. Rows persist across
	in-flight AND completed turns.
-->
{#each groups as [emitter, groupRows], index (emitter)}
	<details class="group max-w-full rounded-md border border-border/40" open={index === 0 || groupRows.some((row) => row.status === "running")}>
		<summary class="flex cursor-pointer select-none items-center gap-1.5 px-1.5 py-1 text-xs font-medium text-foreground/80 [&::-webkit-details-marker]:hidden">
			<ChevronRightIcon class="size-3 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
			<span class="min-w-0 truncate">{emitter}</span>
			<Badge variant="ghost" class="border border-border/60 px-1.5 py-0 text-[10px] font-normal">{groupRows.length}</Badge>
			{#if anyFailed(groupRows)}
				<CircleAlertIcon class="size-3 shrink-0 text-destructive" aria-label="Con errores" />
			{/if}
		</summary>
		<ul class="flex max-w-full flex-col gap-1.5 px-1.5 pb-1.5">
			{#each groupRows as row (row.key)}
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
						{#if row.output !== null}
							<!-- The output as the envelope's truncated preview: pretty-printed JSON (an object/array value) in the `<pre>` block, anything else the compacted one-liner. -->
							<details class="group min-w-0 max-w-full [&_summary::-webkit-details-marker]:hidden">
								<summary class="flex cursor-pointer items-center gap-0.5 truncate underline decoration-dotted underline-offset-2">
									<ChevronRightIcon class="size-3 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
									salida
								</summary>
								{#if row.outputJson}
									<pre class="mt-1 max-h-64 max-w-full overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px]">{row.output}</pre>
								{:else}
									<code class="mt-1 block max-w-full overflow-x-auto rounded bg-muted/60 px-1.5 py-0.5 font-mono text-[11px] whitespace-pre">{row.output}</code>
								{/if}
							</details>
						{/if}
					{/if}
				</li>
			{/each}
		</ul>
	</details>
{/each}
