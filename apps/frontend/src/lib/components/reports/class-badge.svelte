<script lang="ts">
	import { Badge } from "#lib/components/ui/badge/index.js";
	import type { ReportNameDisplay } from "#lib/reports/parse-name.js";
	import { REPORT_CLASS_LABELS } from "#lib/state/reports.svelte.js";

	/**
	 * The class badge the reports views display: voice per class (destructive
	 * for anomalies, secondary for on-demand, default for executive). A
	 * parse-null name renders NOTHING — the raw name is already the honest
	 * display; a fake class badge would be a lie.
	 */
	let { display }: { display: ReportNameDisplay | null } = $props();

	const variant = $derived.by(() => {
		switch (display?.reportClass) {
			case "anomalias":
				return "destructive" as const;
			case "bajo-demanda":
				return "secondary" as const;
			case "ejecutivo":
				return "default" as const;
			default:
				return "outline" as const;
		}
	});
</script>

{#if display !== null}
	<Badge {variant}>{REPORT_CLASS_LABELS[display.reportClass]}</Badge>
{/if}
