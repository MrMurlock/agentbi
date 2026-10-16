<script lang="ts">
	import { page } from "$app/state";
	import { Badge } from "#lib/components/ui/badge/index.js";
	import { Button } from "#lib/components/ui/button/index.js";
	import Separator from "#lib/components/ui/separator/separator.svelte";
	import ArrowLeftIcon from "@lucide/svelte/icons/arrow-left";
	import FileTextIcon from "@lucide/svelte/icons/file-text";
	import { goto } from "$app/navigation";
	import { parseReportName, REPORT_CLASSES } from "#lib/reports/parse-name.js";
	import { reports, formatStamp } from "#lib/state/reports.svelte.js";
	import ReportBody from "#lib/components/reports/report-body.svelte";
	import ClassBadge from "#lib/components/reports/class-badge.svelte";

	/**
	 * The FULL report view (card slice 3): header from the pinned grammar
	 * display, body through the SAME renderMarkdown + plot-cache pipeline
	 * the preview drawer rides, and an honest not-found state for a
	 * garbage/unknown name (both spell the error the seam raised).
	 */

	// SvelteKit serves decoded params; a second decode that throws or
	// round-trips intact is the tolerant read of a `.md` segment.
	const name = $derived.by(() => {
		const raw = page.params.name ?? "";
		try {
			return decodeURIComponent(raw) === raw ? raw : decodeURIComponent(raw);
		} catch {
			return raw;
		}
	});

	// Display parses LOCALLY (pure function over the name) — the full view
	// never depends on the list being hydrated; a parse-null name shows raw.
	const display = $derived(parseReportName(name));

	// The content load is the state module's keyed cache, shared with the
	// preview drawer — one fetch per name, ever.
	$effect(() => {
		void reports.ensure(name);
	});

	const content = $derived(reports.content(name));
</script>

<div class="h-full overflow-y-auto">
	<div class="mx-auto flex w-full max-w-3xl flex-col px-6 py-8">
		<Button variant="ghost" size="sm" class="w-fit gap-1 px-2 text-muted-foreground" onclick={() => goto("/reports")}>
			<ArrowLeftIcon data-icon="inline-start" class="size-3.5" />
			Reportes
		</Button>

		<div class="mt-4 flex items-start gap-3">
			<span class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted">
				<FileTextIcon class="size-5 text-muted-foreground" />
			</span>
			<div class="min-w-0 flex-1">
				<h1 class="text-lg leading-tight font-semibold">
					{#if display !== null}
						{display.title}
					{:else}
						<span class="break-all font-mono text-sm font-medium">{name}</span>
					{/if}
				</h1>
				<div class="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
					{#if display !== null}
						<ClassBadge {display} />
						{formatStamp(display.stamp)}
					{:else}
						<Badge variant="outline">sin clase</Badge>
						nombre no conforme a la gramática de reportes
						({REPORT_CLASSES.join(" / ")})
					{/if}
				</div>
			</div>
		</div>

		<Separator class="my-5" />

		<div class="min-w-0">
			<ReportBody {content} />
		</div>
	</div>
</div>
