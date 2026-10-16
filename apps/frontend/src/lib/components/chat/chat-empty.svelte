<script lang="ts">
	import * as Empty from "#lib/components/ui/empty/index.js";
	import BotIcon from "@lucide/svelte/icons/bot";
</script>

<!--
	The init-chat state: what the workspace shows with nothing to render yet —
	the composer (below) is the ONLY way forward, so the CTA is honest: no fake
	buttons, no fake metadata, nothing pretends an existing conversation.
-->
<Empty.Root class="h-full border-none">
	<Empty.Header>
		<Empty.Media variant="icon">
			<BotIcon />
		</Empty.Media>
		<Empty.Title>¿Qué le querés preguntar a AgentBI?</Empty.Title>
		<Empty.Description>
			Consultá los KPIs y datos operativos de la empresa: el asistente responde con análisis,
			gráficos y reportes generados sobre tus datos. Escribí tu consulta en el campo de abajo
			para empezar.
		</Empty.Description>
	</Empty.Header>
</Empty.Root>
