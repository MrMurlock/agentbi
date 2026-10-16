<script lang="ts">
	import * as Sidebar from "#lib/components/ui/sidebar/index.js";
	import ThemeToggle from "#lib/components/theme-toggle.svelte";
	import { chat } from "#lib/state/chat.svelte.js";
	import ChartColumnIcon from "@lucide/svelte/icons/chart-column";
	import MessageSquareIcon from "@lucide/svelte/icons/message-square";
	import PlusIcon from "@lucide/svelte/icons/plus";
	import SparklesIcon from "@lucide/svelte/icons/sparkles";
	import { goto } from "$app/navigation";
	import { page } from "$app/state";

	/**
	 * The shell's two areas; `isActive` rides the router state, so deep report
	 * routes (`/reports/*`) keep the Reportes entry lit as the full view lands.
	 */
	const chatActive = $derived(page.url.pathname === "/");
	const reportsActive = $derived(page.url.pathname.startsWith("/reports"));

	/**
	 * The two chat entry points both lead at `/`, over the chat state module:
	 * "Nuevo chat" mints the UUID client-side and carries it on
	 * `createSession` (the untitled init state); the rows open existing
	 * sessions. The shell owns the actions and the navigation; the state owns
	 * the rows and the selection.
	 *
	 * A failed `chat.startNewChat()` rethrows by design (fix-slice-5 pin:
	 * surface + rethrow — the state's `selectError` already carries the
	 * story), so THIS call site holds the card-enumerated script-level catch:
	 * its only job is keeping the rejection out of the void site — the state
	 * surface owns the message, and the navigation is skipped on failure.
	 */
	async function startNewChat(): Promise<void> {
		await chat.startNewChat();
		await goto("/");
	}

	async function openSession(id: string): Promise<void> {
		await chat.select(id);
		await goto("/");
	}
</script>

<Sidebar.Root collapsible="icon">
	<Sidebar.Header>
		<div class="flex items-center gap-2 px-2 py-1.5 text-base leading-none font-semibold">
			<SparklesIcon class="size-5 shrink-0 text-primary" />
			<span>AgentBI</span>
		</div>
	</Sidebar.Header>

	<Sidebar.Content>
		<Sidebar.Group>
			<Sidebar.GroupLabel>Áreas</Sidebar.GroupLabel>
			<Sidebar.GroupContent>
				<Sidebar.Menu>
					<Sidebar.MenuItem>
						<Sidebar.MenuButton isActive={chatActive} tooltipContent="Chat">
							{#snippet child({ props })}
								<a href="/" {...props}>
									<MessageSquareIcon />
									<span>Chat</span>
								</a>
							{/snippet}
						</Sidebar.MenuButton>
					</Sidebar.MenuItem>
					<Sidebar.MenuItem>
						<Sidebar.MenuButton isActive={reportsActive} tooltipContent="Reportes">
							{#snippet child({ props })}
								<a href="/reports" {...props}>
									<ChartColumnIcon />
									<span>Reportes</span>
								</a>
							{/snippet}
						</Sidebar.MenuButton>
					</Sidebar.MenuItem>
				</Sidebar.Menu>
			</Sidebar.GroupContent>
		</Sidebar.Group>

		<!-- The Chats group rides the chat state module: rows for `SessionSummary`s
			(newest first), the active highlight on the selected session, and untitled
			rows spelled as they are — the init state, never fake metadata. The boot
			catch's inline failure line renders here too, where the list lives: an
			unknown list is NOT "no chats", so the empty line yields to it. -->
		<Sidebar.Group>
			<Sidebar.GroupLabel>Chats</Sidebar.GroupLabel>
			<Sidebar.GroupAction
			title="Nuevo chat"
			onclick={() => void startNewChat().catch(() => {})}
		>
				<PlusIcon />
				<span class="sr-only">Nuevo chat</span>
			</Sidebar.GroupAction>
			<Sidebar.GroupContent>
				<Sidebar.Menu>
					{#each chat.sessions as session (session.id)}
						<Sidebar.MenuItem>
							<Sidebar.MenuButton
								isActive={session.id === chat.selectedId}
								tooltipContent={session.title ?? "Nueva conversación"}
								onclick={() => void openSession(session.id)}
							>
								<span class="min-w-0 truncate">{session.title ?? "Nueva conversación"}</span>
							</Sidebar.MenuButton>
						</Sidebar.MenuItem>
					{/each}
					{#if chat.listError !== null}
						<li class="px-3 py-1 text-xs text-destructive">{chat.listError}</li>
					{:else if chat.sessions.length === 0}
						<li class="px-3 py-1 text-sm text-muted-foreground">Aún no hay chats.</li>
					{/if}
					{#if chat.selectError !== null}
						<!-- The fix-slice-5 honest line: a failed open (thread read-back or
							createSession) was surfaced by the state's OWN catch; the 401 case
							is the dialog's instead and never renders here. Same visual family
							as the boot `listError` line above. -->
						<li class="px-3 py-1 text-xs text-destructive" role="alert">
							No se pudo abrir la conversación: {chat.selectError}
						</li>
					{/if}
				</Sidebar.Menu>
			</Sidebar.GroupContent>
		</Sidebar.Group>
	</Sidebar.Content>

	<Sidebar.Footer>
		<div class="flex items-center justify-start px-2 group-data-[collapsible=icon]:justify-center">
			<ThemeToggle />
		</div>
	</Sidebar.Footer>

	<Sidebar.Rail />
</Sidebar.Root>
