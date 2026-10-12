# Agent runtime S4 — the REPL entry point, main.ts composition, and the docs ledger

- Status: Done (308ec8c)
- Classification: **structural.** The runtime becomes reachable by a human, and the repository's
  prose matches the machine. Series **S1→S4** — depends on S3's runtime; closes the series. This is
  the slice that owns every **AGENTS.md / docs cross-update** the series needs (per the series'
  ownership rule; S1–S3 only matter as assertions).

## Outcome

`apps/server/src/main.ts` becomes < 30 lines of composition that end in an interactive session. The
REPL is the **user-facing entry point until a web UI exists**: this repo has no HTTP server, so the
REPL is simply how a human talks to the agent now. Its module (`src/agents/repl.ts`) is separate and
importable for exactly one reason — **gate G2 forbids tests from reaching `main.ts`** — so the loop is
driveable by tests with injected IO. One-shot `--ask "<question>"` prints the answer and exits; the
exit code is the contract (0 answered, 1 failed).

## Scenarios

- Given the REPL, when a user types a question, then the answer prints to stdout and the loop
  continues (the thread id from her session carries continuity between turns).
- Given `--ask "how many orders?"`, when main.ts runs, then stdout carries ONLY the answer, errors go
  to stderr, exit code is 0 (or 1 with the repairable message).
- Given `/domains` or `/kpis <domain-id>`, when typed, then the listing (or a repairable hint) prints
  without touching the LLM.
- Given a documented claim about boot/flags/conf in `AGENTS.md`, when a reviewer reads it after this
  slice, then it matches the machine (the v7 docs ledger below is the diff list).

## Constraints

- Gates unchanged: no test reaches `main.ts` (G2) — everything new is importable; `main.ts` stays
  composition only (top-level boot, as today); no `import.meta` (the "main entry guard" stays deleted).
- The v7 channel split is minimal: **answers and command output → stdout; failures → stderr**. No
  progress channel exists — its ABSENCE is the contract (removed by the v7 simplification).
- `src/agents/prompts/*.md` are tracked by default (no gitignore exception needed); `conf.yaml`,
  `kpis/`, `generated.log`, `layer.bak`, `domains/`-service files keep their existing ignore/track
  state from S1.

## Interface — `repl.ts`

```ts
// apps/server/src/agents/repl.ts (illustrative)
export interface ReplIo {
	read: AsyncIterable<string>;   // readline async iterator in tests
	write(line: string): void;     // stdout: the answer, command output, the banner
	error(line: string): void;     // stderr: failures (repairable messages)
}

export async function runRepl(runtime: AgentRuntime, io: ReplIo, mode: { oneShot?: string } = {}): Promise<number> {
	const threadId = `repl-${crypto.randomUUID()}`; // ONE thread per session → checkpointer continuity
	if (mode.oneShot !== undefined) {
		try {
			io.write(await runtime.ask(mode.oneShot, threadId));
			return 0;
		} catch (error) {
			io.error(errorMessage(error));
			return 1;
		}
	}
	io.write("AgentBI. Ask a question; /exit to quit; /domains; /kpis <domain-id>");
	for await (const line of io.read) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		if (trimmed === "/exit") return 0;      // Ctrl-D = EOF of io.read → the same exit path (0)
		if (trimmed === "/domains") {
			const list = await runtime.listDomains();
			io.write(list.map((d) => `${d.id} · ${d.name} · ${d.kpis} KPI(s)`).join("\n"));
			continue;
		}
		if (trimmed.startsWith("/kpis")) {
			io.write(await runtime.listKpis(trimmed.slice(5).trim()));
			continue;
		}
		try {
			io.write(await runtime.ask(trimmed, threadId));
		} catch (error) {
			io.error(errorMessage(error)); // stderr; keeps looping; messages are repairable by design
		}
	}
	return 0;
}
```

## Interface — `main.ts` (final composition; keys fail loud AFTER boot)

```ts
// apps/server/src/main.ts (illustrative — module top level, as today)
import { boot, realDeps } from "./boot";
import { openDataLayer } from "./data-access";
import { createChatModel, roleModel } from "./agents/chat-model";
import { createAgentRuntime } from "./agents/agent-runtime";
import { runRepl } from "./agents/repl";
import { resolvePaths } from "./resolve-paths";

const paths = resolvePaths();
const dataLayer = await openDataLayer({ structured: { databasePath: paths.dataFile } });

// boot reads keys LAZILY (createLlm only inside a stage that runs) — a generating-free boot needs none.
const result = await boot(realDeps(paths, dataLayer), {
	paths,
	forceKpiGen: process.argv.includes("--force-kpi-gen"),
	forceDomainGen: process.argv.includes("--force-domain-gen"),
});

// Keys are read EAGERLY here — AFTER boot; the failure names the key (OPENCODE_API_KEY / GOOGLE_API_KEY).
const runtime = await createAgentRuntime({
	configLoader: result.registry.getConfigLoader(), // the sanctioned seam, injected
	dataLayer,
	models: {
		orchestrator: createChatModel(roleModel(result.config.conf, "orchestrator")),
		subagents: createChatModel(roleModel(result.config.conf, "subagents")), // boot's guard makes the null throw unreachable
	},
});

process.exit(await runRepl(runtime, stdIo(), { oneShot: oneShotQuestion(process.argv) })); // `--ask "<q>"` or undefined
```

## The docs ledger (THIS slice owns it)

Edits to `AGENTS.md`, `docs/CONTEXT.md`, `docs/research/server-adoption-blockers.md` §8, and the story
ledger, so prose matches the machine:

1. **Two-rung ladder + both flags**: rung 1 = Stage A fallback for an absent/empty catalogue; rung 2 =
   Stage B; `--force-domain-gen` = cascade with the PRE-CLEAR archive; `--force-kpi-gen` = rung 2 only;
   `--force-gen` gone.
2. **Tracked catalogue invariants**: `apps/server/config/kpis/domains/*.yaml` committed; boot never
   deletes the catalogue outside a cascade.
3. **REQUIRED `conf.yaml llm:` section** — four roles; keys stay in `.env`; the boot-level guard fails
   pre-mkdir; **a fresh clone must author gitignored conf.yaml before the first boot**.
4. **"LLM now also runs at query time"** — a direct correction of the existing "never at query time" line.
5. `conf.yaml` `domains.count` load-bearing again (rung 1's seed).
6. Rung-2 throw recovery replaces the old "two deletions" note (`rm generated.log` alone with kpis
   present still does nothing — the kpis dominance is non-cascade).
7. The two `data-integration` exports noted in the spec surface ledger (`bindNamedParameters`,
   `assertSelectStatement`).
8. Prompt files tracked under `src/agents/prompts/` (no exception); the REPL-as-entry-point role.
9. Hono future slice paragraph (`POST /ask { prompt, threadId? }` wraps the same `ask() → string`).

## Delivery slices (this card IS slice 4)

1. **repl.ts + main.ts wiring + the docs ledger.** No hono route; no session persistence beyond the
   in-memory checkpointer (Postgres saver + the Prisma checkpointer schema documented as the later swap).
   verification: `bun test src` (fake io + fake runtime) — no keys, no infra, no network.

## Verification

- Profile: **pure** (the real door-opening is a manual run; everything testable is injected).
- Evidence: the AC set below; `bun run test` 4/4; gates untouched.
- Rationale: the loop's decisions are exit codes and channel routing over a fake runtime; the live
  smoke (S3's) already validated the real model path.

## Acceptance criteria

1. `runRepl` unit tests with fake io + fake runtime: `/exit` → 0; EOF/Ctrl-D → 0; empty line re-prompts;
   `/domains` renders id·name·count; `/kpis <id>` renders the digest or the repairable hint; one-shot
   success → 0 + the answer on stdout; one-shot failure → 1 + the repairable message on stderr.
2. **Channel split (v7 minimal form)**: answers and command output → stdout; failures → stderr; no
   progress channel exists. Piped-`--ask` test: stdout = the answer verbatim.
3. One-shot + REPL never import `src/main.ts` (G2); `main.ts` stays < 30 lines of composition.
4. Continuity: two sequential `ask`s through the fake runtime share one threadId per REPL session
   (asserted via the fake runtime's recorded threads).
5. Docs reviewed against the S1/S2/S3 ACs — no stale claims (via the ledger above, items 1–9).
6. `bun run test` 4/4; gates G1–G4 green.

## Out of scope

- HTTP serving (the hono wrap is future), token streaming, persistence swap (Postgres/Prisma
  checkpointer documented instead), report-writer build, prompt-content authoring beyond the three
  S3 files, any progress/provenance machinery (v7 direct).
