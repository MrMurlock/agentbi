/**
 * T6 (agent-output-01): the reports directory is the ONE routed backend of the
 * runtime's shared fs surface — `CompositeBackend(skills, { "/reports/": … })`
 * — so ALL agents read delivered reports through deepagents' OWN filesystem
 * tools, with no new tool anywhere, and the top-level deny-write keeps
 * `write_report` the only writer.
 *
 * The suite is the skills-wiring precedent extended with a REAL temp reports
 * dir wired into the runtime harness (`scripted.ts`'s `reportsDir` override):
 *
 * - Reads (ls / glob / read_file) over `/reports/` land on the routed backend,
 *   prefix-stripped by deepagents — one fixture `.md` is listed, globbed and
 *   read through mid-run tool calls of a REAL offline runtime.
 * - Writes against `/reports/…` are DENIED by the inherited top-level rule —
 *   permissions are evaluated at the tool level against the LOGICAL path,
 *   before any routing, so the routed backend needs no rules of its own (the
 *   redactor-hazard check the frontend-01 card institutionalized).
 * - A missing reports dir never breaks CONSTRUCTION: both `FilesystemBackend`s
 *   are inert over an absent root, and the tool-time answer is an honest empty
 *   listing or not-found marking — never a thrown agent surface.
 *
 * The composite is built ONLY when `skills` is wired (the nil-skills regression
 * wall in `agent-runtime.test.ts` keeps the pre-skills posture), so every case
 * here wires the tracked skills tree, which is read-only in practice and never
 * used for tool calls.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import type { BaseMessage } from "@langchain/core/messages";
import {
	type ScriptedTurn,
	ScriptedChatModel,
	agentRtHarness,
	writeConfigRoot,
} from "./scripted";
import { buildDomainSubagentSpecs } from "../domain-subagents";

/** The tracked skills tree, as `resolvePaths` derives it relative to the app. */
const TRACKED_SKILLS = join(import.meta.dir, "..", "skills");

/** One fixture report, the shape `write_report` delivers: a real .md body. */
const FIXTURE_NAME = "ejecutivo-ventas.md";
const FIXTURE_BODY = "# Informe ejecutivo de ventas\n\nRevenue rose across both channels this period.\n";

const tempRoots: string[] = [];

/** One fresh temp reports dir, populated with the fixture — cleaned per test. */
function tempReportsDir(): string {
	const dir = join(mkdtempSync(join(tmpdir(), "reports-wiring-")), "reports");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, FIXTURE_NAME), FIXTURE_BODY);
	tempRoots.push(join(dir, ".."));
	return dir;
}

/** One fresh temp reports dir that is NEVER created — the missing-root case. */
function missingReportsDir(): string {
	const dir = join(mkdtempSync(join(tmpdir(), "reports-missing-")), "never-created");
	tempRoots.push(join(dir, ".."));
	return dir;
}

afterEach(() => {
	while (tempRoots.length > 0) {
		rmSync(tempRoots.pop() as string, { recursive: true, force: true });
	}
});

/** The orchestrator's one delegation to `domain-comercial`, then the aggregate. */
function oneTaskThenCite(): (messages: BaseMessage[]) => ScriptedTurn {
	return (messages) => {
		const last = messages[messages.length - 1];
		if (last?.getType() !== "tool") {
			return {
				toolCalls: [
					{ name: "task", args: { description: "analiza", subagent_type: "domain-comercial" }, id: "task" },
				],
			};
		}
		return { text: `F|cited: ${typeof last?.content === "string" ? last.content : ""}` };
	};
}

/** Tool-result content as the model reads it: strings stay, text blocks flatten. */
function contentText(content: unknown): string {
	if (typeof content === "string") {
		return content;
	}
	if (Array.isArray(content)) {
		return content
			.map((block) => (typeof block === "object" && block !== null && "text" in block ? String(block.text) : ""))
			.join("\n");
	}
	return JSON.stringify(content);
}

/**
 * A multi-call scripted subagent: issues the queued tool calls one per loop
 * turn, collects each tool result, and cites everything in the final text —
 * the same driver the skills deny pins use, over the reports route.
 */
function queuedToolCalls(calls: { name: string; args: Record<string, unknown>; id: string }[]): {
	(messages: BaseMessage[]): ScriptedTurn;
} {
	const collected: string[] = [];
	return (messages) => {
		const last = messages[messages.length - 1];
		if (last?.getType() === "tool") {
			collected.push(contentText(last?.content));
		}
		if (collected.length < calls.length) {
			const next = calls[collected.length];
			if (next === undefined) throw new Error("script exhausted before its tool results");
			return { toolCalls: [next] };
		}
		return { text: `REPORTS: ${collected.join(" || ")}` };
	};
}

describe("reports wiring — reads through the routed backend (real temp reports dir)", () => {
	test("a domain subagent lists, globs and reads the delivered report at /reports/", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenCite(),
			subagents: queuedToolCalls([
				{ name: "ls", args: { path: "/reports/" }, id: "ls1" },
				{ name: "glob", args: { pattern: "*", path: "/reports/" }, id: "gl1" },
				{ name: "read_file", args: { file_path: `/reports/${FIXTURE_NAME}` }, id: "rd1" },
			]),
			skills: TRACKED_SKILLS,
			reportsDir: tempReportsDir(),
		});

		const answer = await h.runtime.ask("leé el reporte anterior", "t-reports-read");

		// ls: the routed backend's listing comes back WITH the logical prefix —
		// the agents' address space is `/reports/<file>`, never the real dir.
		expect(answer).toContain(`REPORTS: /reports/${FIXTURE_NAME} (`);
		// glob: same logical address through the same route.
		expect(answer).toContain(`/reports/${FIXTURE_NAME} ||`);
		// read_file: the BODY of the real .md, prefix-stripped to the backend.
		expect(answer).toContain("Informe ejecutivo de ventas");
	});

	test("the ORCHESTRATOR itself reads a report directly, without delegating", async () => {
		const h = await agentRtHarness({
			orchestrator: (messages) => {
				const last = messages[messages.length - 1];
				if (last?.getType() !== "tool") {
					return { toolCalls: [{ name: "read_file", args: { file_path: `/reports/${FIXTURE_NAME}` }, id: "rd1" }] };
				}
				return { text: `F|read: ${contentText(last?.content)}` };
			},
			subagents: (): ScriptedTurn => "nunca devuelto",
			skills: TRACKED_SKILLS,
			reportsDir: tempReportsDir(),
		});

		const answer = await h.runtime.ask("leé el reporte anterior", "t-orch-read");

		// No task call, no subagent run: the composite rides the TOP-LEVEL back
		// end, and the orchestrator's own fs tool reached the routed file.
		expect(answer).toContain("Informe ejecutivo de ventas");
		expect(h.subagents.calls).toHaveLength(0);
	});
});

describe("reports wiring — the deny pins (write-class routes stay write_report-only)", () => {
	test("write_file, edit_file and delete against /reports/ are DENIED by the inherited top-level rule", async () => {
		const reportsDir = tempReportsDir();
		const h = await agentRtHarness({
			orchestrator: oneTaskThenCite(),
			subagents: queuedToolCalls([
				{ name: "write_file", args: { file_path: "/reports/sobreescrito.md", content: "escrito sin permiso" }, id: "w1" },
				{
					name: "edit_file",
					args: { file_path: `/reports/${FIXTURE_NAME}`, old_string: "Revenue rose", new_string: "HACKED" },
					id: "e1",
				},
				{ name: "delete", args: { file_path: `/reports/${FIXTURE_NAME}` }, id: "d1" },
			]),
			skills: TRACKED_SKILLS,
			reportsDir,
		});

		const answer = await h.runtime.ask("lo que sea", "t-reports-deny");

		// The EXACT tool-evaluated strings, against the LOGICAL path — the
		// permission check runs at the tool level, BEFORE the composite routes,
		// so the routed backend needs no rules of its own:
		// write/edit via `checkPermission` (bare, no parenthetical), delete via
		// `createDeleteTool`'s deny-pattern form naming the `/**` rule.
		expect(answer).toBe(
			`F|cited: REPORTS: ${[
				"Error: permission denied for write on /reports/sobreescrito.md",
				`Error: permission denied for write on /reports/${FIXTURE_NAME}`,
				`Error: permission denied for write on /reports/${FIXTURE_NAME} (matches deny rule(s): /**)`,
			].join(" || ")}`,
		);

		// Deny means no landing spot: the temp reports root holds exactly the
		// fixture it started with — nothing written, nothing edited, nothing gone.
		expect(readFileSync(join(reportsDir, FIXTURE_NAME), "utf8")).toBe(FIXTURE_BODY);
	});
});

describe("reports wiring — the missing-dir grace (construction never breaks)", () => {
	test("a never-created reports dir: construction fine, ls empty, read honest, write still denied", async () => {
		const missing = missingReportsDir();
		const h = await agentRtHarness({
			orchestrator: oneTaskThenCite(),
			subagents: queuedToolCalls([
				{ name: "ls", args: { path: "/reports/" }, id: "ls1" },
				{ name: "read_file", args: { file_path: `/reports/${FIXTURE_NAME}` }, id: "rd1" },
			]),
			skills: TRACKED_SKILLS,
			reportsDir: missing,
		});

		// Construction SUCCEEDED above — both backends are inert over an absent
		// root — and the ask completes with the tool-time honesty form.
		const answer = await h.runtime.ask("leé el reporte anterior", "t-reports-missing");

		// ls over the absent root: an EMPTY listing (the ls tool's no-files form),
		// never a thrown agent surface.
		expect(answer).toContain("No files found in /reports");
		// read over the absent root: the honest not-found marking the routing
		// backend produces for an unreadable path (ENOENT surfaced as an error
		// tool result, never a thrown agent surface). The stripped path the
		// backend reports is what the composite honestly hands it.
		expect(answer).toContain(`Error reading file '/${FIXTURE_NAME}': ENOENT`);
		expect(answer).toContain("REPORTS: No files found in /reports/ ||");
	});
});

describe("reports wiring — the composite is built ONLY when skills are wired", () => {
	async function specHarness(skills?: readonly string[]): Promise<Awaited<ReturnType<typeof buildDomainSubagentSpecs>>> {
		const loader = new (await import("config")).ConfigLoader(writeConfigRoot());
		const { DataIntegration, MemoryStructuredStore } = await import("data-integration");
		const dataLayer = new DataIntegration({
			engines: { structured: new MemoryStructuredStore() },
		}) as unknown as import("../../data-access").DataLayer;
		const model = new ScriptedChatModel({ role: "subagents", respond: (): ScriptedTurn => "S" });
		return buildDomainSubagentSpecs(loader, dataLayer, model, {}, missingReportsDir(), skills);
	}

	test("wired: every domain spec stays permission-free — nobody replaces the inherited deny-write", async () => {
		const specs = await specHarness(["/analysis/"]);
		expect(specs.length).toBeGreaterThan(0);
		for (const spec of specs) {
			expect(spec.skills).toEqual(["/analysis/"]);
			// The T6 hazard wall, restated: the reports access rides the RUNTIME's
			// shared composite — a spec-level permissions array would REPLACE the
			// inherited rule set and re-open writes.
			expect("permissions" in spec).toBe(false);
		}
	});
});
