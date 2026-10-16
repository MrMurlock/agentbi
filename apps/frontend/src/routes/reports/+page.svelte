<script lang="ts">
	// The reports area composes its views from `src/lib/components/reports/` —
	// the page owns nothing: the list (rows + drawer) and the full view live
	// behind their own components.
	import ReportsList from "#lib/components/reports/reports-list.svelte";
</script>

<ReportsList />
