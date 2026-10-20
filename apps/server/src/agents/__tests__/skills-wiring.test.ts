/**
 * The S5 skills seam, offline end-to-end: the real deepagents graph driven by
 * scripted role models, over REAL skills directories.
 *
 * Two roots, split on safety:
 * - The **tracked tree** (`src/agents/skills`, import.meta.dir-relative —
 *   `__tests__` is the sanctioned G1 exemption) mounts for the DISCLOSURE pins:
 *   the `## Skills System` block, the four analysis names, the backend-relative
 *   paths. Nothing in these runs writes; read_file is never even scripted.
 * - A **throwaway temp copy** of one skill dir mounts for the DESTRUCTIVE pins:
 *   `write_file`/`edit_file`/`delete` go through the middleware-built tools of a
 *   wired runtime. If the deny ever failed, the write would land in the temp
 *   root — never the tracked tree — and the tracked tree's git cleanliness is
 *   asserted anyway.
 *
 * The regression wall for `skills` unset stays in `agent-runtime.test.ts`; the
 * default-off case here pins only what that wall cannot see: no block anywhere.
 */

import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, jest, test } from "bun:test";
import type { BaseMessage } from "@langchain/core/messages";
import { DataIntegration, MemoryStructuredStore } from "data-integration";
import type { ConfigLoader } from "config";
import { type ScriptedTurn, ScriptedChatModel, agentRtHarness, writeConfigRoot } from "./scripted";
import { buildDomainSubagentSpecs } from "../domain-subagents";

/** `apps/server` — three levels above `__tests__`; git status runs against it. */
const APP_DIR = join(import.meta.dir, "..", "..", "..");
/** The tracked skills tree, as `resolvePaths` derives it relative to the app. */
const TRACKED_SKILLS = join(import.meta.dir, "..", "skills");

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

/** The system message the model actually saw on one scripted model's call. */
function systemOf(call: { messages: { type: string; content: string }[] } | undefined): string {
	return call?.messages.find((message) => message.type === "system")?.content ?? "";
}

afterEach(() => {
	jest.restoreAllMocks();
});

describe("skills wiring — the disclosure pins (tracked tree, read-only use)", () => {
	test("wired: the subagent's system message carries ## Skills System with the four analysis skills and their paths", async () => {
		expect(existsSync(TRACKED_SKILLS)).toBe(true);
		const h = await agentRtHarness({
			orchestrator: oneTaskThenCite(),
			subagents: (): ScriptedTurn => "analisis listo",
			skills: TRACKED_SKILLS,
		});

		const answer = await h.runtime.ask("¿Cómo va el negocio?", "t-skills");

		expect(answer).toBe("F|cited: analisis listo");
		// The block: names, descriptions (the Spanish activation paragraphs) and
		// the backend-relative paths the loader derives from the group source.
		const subSystem = systemOf(h.subagents.calls[0]);
		expect(subSystem).toContain("## Skills System");
		expect(subSystem).toContain("- **bi-analysis**:");
		expect(subSystem).toContain("- **decision-support**:");
		expect(subSystem).toContain("/analysis/bi-analysis/SKILL.md");
		expect(subSystem).toContain("/analysis/decision-support/SKILL.md");
		// The plotting skill rides the same group source — its disclosure line and
		// its backend-relative path are pinned by name, like the three siblings.
		expect(subSystem).toContain("- **plotting**:");
		expect(subSystem).toContain("/analysis/plotting/SKILL.md");
		// data-references (T4) rides the same mounted group — the fourth analysis
		// skill's disclosure line and its backend-relative path, pinned like the
		// siblings; the enumeration itself stays directory-driven.
		expect(subSystem).toContain("- **data-references**:");
		expect(subSystem).toContain("/analysis/data-references/SKILL.md");
		// Group-parent source convention: the paths sit under one `/analysis/` group,
		// rendered as the group's own labeled skills source.
		expect(subSystem).toContain("**Analysis Skills**: `/analysis/`");
		// Slice 3's flip: the orchestrator now carries its OWN group and its block
		// APPEARS — sources convention (`/orchestrating/`), and the doers'
		// procedures stay out of the delegator's prompt.
		const orchSystem = systemOf(h.orchestrator.calls[0]);
		expect(orchSystem).toContain("## Skills System");
		expect(orchSystem).toContain("**Orchestrating Skills**: `/orchestrating/`");
		expect(orchSystem).toContain("/orchestrating/delegacion/SKILL.md");
		// And nothing inherited: the orchestrator's block lists the orchestrating
		// group only — no `/analysis/`, no `/reporting/` (the deepagents 1.15.1
		// top-level skills do not leak into the subagent specs; those carry their
		// own sources, asserted below).
		expect(orchSystem).not.toContain("/analysis/");
		expect(orchSystem).not.toContain("/reporting/");
		// The wiring does not disturb the loop: one delegation decision, one
		// aggregate, exactly one subagent run.
		expect(h.orchestrator.calls).toHaveLength(2);
		expect(h.subagents.calls).toHaveLength(1);
	});

	test("default-off: with `skills` unset no recorded system message contains the block", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenCite(),
			subagents: (): ScriptedTurn => "s",
		});
		await h.runtime.ask("pregunta", "t-off");

		const withBlock = [...h.orchestrator.calls, ...h.subagents.calls].map(systemOf).filter((system) =>
			system.includes("## Skills System"),
		);
		expect(withBlock).toEqual([]);
	});
});

describe("skills content — the data-references skill teaches the pinned cap numbers (T4)", () => {
	/** The tracked skill body the subagents read through the disclosure. */
	function skillBody(): string {
		return readFileSync(join(TRACKED_SKILLS, "analysis", "data-references", "SKILL.md"), "utf8");
	}

	test("the taught cap numbers match the tool contracts exactly — no wrong-referent blanket survives", () => {
		const body = skillBody();
		// discover: ids come from describe_database + the reference field the KPI
		// tools RETURN, never from list_kpis.
		expect(body).toContain("Los ids NO salen de `list_kpis`");
		expect(body).toContain("`get_kpi` y las herramientas de derivación DEVUELVEN");
		// read_reference: default 10, explicit reachable to 100, offset pages.
		expect(body).toContain("por defecto 10, tope 100");
		expect(body).toContain("`offset` pagina");
		// filter/join carry NO row limit.
		expect(body).toContain("sin tope de filas");
		// aggregate caps its OUTPUT rows at 1000.
		expect(body).toContain("tope de salida ≤ 1000");
		// sample: the ONLY 10 000 is the sample's SELECTION bound, never the delivery.
		expect(body).toContain("selección ≤ 10000");
		expect(body).toContain("nunca entrega las 10000 filas");
		// the tool RETURNS a new reference id plus a ≤10-row preview.
		expect(body).toContain("≤ 10 filas");
		// plots read up to 5000 rows — aggregate first when over.
		expect(body).toContain("5000 filas");
		// describe_reference's output semantics are taught BEFORE operating.
		expect(body).toContain("describe_reference ANTES de operar");
		expect(body).toContain("`statistics` por columna");
	});
});

describe("skills content — the plotting skill teaches chart selection (T3)", () => {
	/** The tracked skill body the subagents read through the disclosure. */
	function plottingBody(): string {
		return readFileSync(join(TRACKED_SKILLS, "analysis", "plotting", "SKILL.md"), "utf8");
	}

	test("visualizationType is taught as a SUGGESTION with a default map, never an obligation", () => {
		const body = plottingBody();
		expect(body).toContain("es una SUGERENCIA, no una orden");
		expect(body).toContain("declara por qué si lo cambias");
		expect(body).toContain("punto de partida por defecto");
		// The obligation stance of the pre-T3 skill is gone from the file.
		expect(body).not.toContain("deja que ese tipo declarado dirija");
	});

	test("the decision list covers the pinned chart forms, aggregate-before-plot and failure modes intact", () => {
		const body = plottingBody();
		// The decision list (T3): each pinned form teaches its mark and its when.
		expect(body).toContain("la forma de los datos y la pregunta deciden, no la costumbre");
		expect(body).toContain("Serie temporal");
		expect(body).toContain("`line`");
		expect(body).toContain("Categorías comparables o rankeadas");
		expect(body).toContain("etiquetas son largas");
		expect(body).toContain("Distribución de un valor");
		expect(body).toContain("histograma");
		expect(body).toContain("Dos columnas numéricas");
		expect(body).toContain("`point`");
		expect(body).toContain("Proporción del total con pocas partes");
		expect(body).toContain("`arc`");
		expect(body).toContain("apilado");
		// Aggregate-before-plot stays, with the cap and the failure-mode rows.
		expect(body).toContain("≤ 5000 filas");
		expect(body).toContain("antes de graficar");
		expect(body).toContain("NO falla la compilación");
		// The report-token spelling is plain text (the T5 discipline the skill
		// must not unteach — the slice-2 reconciliation item).
		expect(body).not.toContain("`plot:");
	});
});

describe("skills wiring — the spec pins (the specs the runtime is composed from)", () => {
	interface SpecHarness {
		loader: ConfigLoader;
		specs: Awaited<ReturnType<typeof buildDomainSubagentSpecs>>;
	}

	/** A throwaway plots dir beside each construction (dirs are per-test-run temp files). */
	function plotDir(): string {
		const dir = join(mkdtempSync(join(tmpdir(), "skills-plots-")), "plots");
		mkdirSync(dir, { recursive: true });
		return dir;
	}

	async function specHarness(skills?: readonly string[]): Promise<SpecHarness> {
		const loader = new (await import("config")).ConfigLoader(writeConfigRoot()) as ConfigLoader;
		const dataLayer = new DataIntegration({
			engines: { structured: new MemoryStructuredStore() },
		});
		const model = new ScriptedChatModel({ role: "subagents", respond: (): ScriptedTurn => "S" });
		const specs = await buildDomainSubagentSpecs(loader, dataLayer, model, {}, plotDir(), skills);
		return { loader, specs };
	}

	test("wired: every domain spec carries skills [\"/analysis/\"] and declares NO permissions of its own", async () => {
		const { specs } = await specHarness(["/analysis/"]);

		expect(specs.length).toBeGreaterThan(0);
		for (const spec of specs) {
			expect(spec.skills).toEqual(["/analysis/"]);
			// A spec-level permissions array would REPLACED the inherited deny-write
			// rule set, not merge with it — the S6 hazard the card records.
			expect("permissions" in spec).toBe(false);
		}
	});

	test("unset: the optional param keeps the spec field absent — the pre-skills shape", async () => {
		const { specs } = await specHarness();

		for (const spec of specs) {
			expect("skills" in spec).toBe(false);
			expect("permissions" in spec).toBe(false);
		}
	});
});

describe("skills wiring — the deny pins (throwaway temp root, middleware-built tools)", () => {
	/** One skill dir copied from the tracked tree into a throwaway backend root. */
	function tempSkillsRoot(): string {
		const root = join(mkdtempSync(join(tmpdir(), "skills-deny-")), "skills");
		mkdirSync(join(root, "analysis", "bi-analysis"), { recursive: true });
		copyFileSync(join(TRACKED_SKILLS, "analysis", "bi-analysis", "SKILL.md"), join(root, "analysis", "bi-analysis", "SKILL.md"));
		return root;
	}

	/** The dirty state of the tracked skills tree — slice-refactor states included — whatever git reports for it right now. Config-folder slice 2: the MOUNTED tree (`data/config/skills`) joined the tracked set. */
	function trackedSkillsDirty(): string {
		return execSync(
			"git status --porcelain -- data/config/skills src/agents/skills",
			{ cwd: APP_DIR, encoding: "utf8" },
		).trim();
	}

	test("write_file, edit_file and delete are denied through the runtime's real tools, with the exact strings", async () => {
		// A temp root even though the deny SHOULD make every write class fail:
		// if the inheritance ever regressed, the write lands here, not in the tree.
		const tempRoot = tempSkillsRoot();
		// Nothing about this run may change the tracked tree: snapshot the status
		// before, compare after — equality holds whatever the slice's own commit
		// state is (a mid-restructure staged rename would match itself).
		const dirtyBefore = trackedSkillsDirty();
		// The three attempts the deny must answer, in one scripted subagent run.
		const calls = [
			{ name: "write_file", args: { file_path: "/analysis/unauthorized.md", content: "escrito sin permiso" }, id: "w1" },
			{
				name: "edit_file",
				args: { file_path: "/analysis/bi-analysis/SKILL.md", old_string: "# BI Analysis", new_string: "HACKED" },
				id: "e1",
			},
			{ name: "delete", args: { file_path: "/analysis/bi-analysis/SKILL.md" }, id: "d1" },
		];
		const collected: string[] = [];
		const nextCall = () => {
			const next = calls[collected.length];
			if (next === undefined) throw new Error("deny script exhausted before its third tool result");
			return next;
		};
		const h = await agentRtHarness({
			orchestrator: oneTaskThenCite(),
			subagents: (messages) => {
				const last = messages[messages.length - 1];
				if (last?.getType() !== "tool") {
					return { toolCalls: [nextCall()] };
				}
				collected.push(typeof last?.content === "string" ? last.content : "");
				if (collected.length < calls.length) {
					return { toolCalls: [nextCall()] };
				}
				return { text: `TODAS NEGADAS: ${collected.join(" || ")}` };
			},
			skills: tempRoot,
		});

		const answer = await h.runtime.ask("intenta escribir", "t-deny");

		// The EXACT tool-evaluated strings: write/edit via `checkPermission` (bare,
		// no parenthetical), delete via `createDeleteTool`'s deny-pattern form (the
		// parenthetical naming the rule's literal path) — all answered by the
		// ONE deny-write rule.
		expect(answer).toBe(
			`F|cited: TODAS NEGADAS: ${[
				"Error: permission denied for write on /analysis/unauthorized.md",
				"Error: permission denied for write on /analysis/bi-analysis/SKILL.md",
				"Error: permission denied for write on /analysis/bi-analysis/SKILL.md (matches deny rule(s): /**)",
			].join(" || ")}`,
		);

		try {
			// The tracked tree's cleanliness is the post-test assertion, not the surface.
			expect(trackedSkillsDirty()).toBe(dirtyBefore);
		} finally {
			rmSync(join(tempRoot, ".."), { recursive: true, force: true });
		}
	});
});

describe("skills wiring — the missing-dir pin", () => {
	test("a missing root warns once naming the path, and the wired run still completes with the empty block", async () => {
		const missing = join(mkdtempSync(join(tmpdir(), "skills-missing-")), "not-there");
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const h = await agentRtHarness({
			orchestrator: oneTaskThenCite(),
			subagents: (): ScriptedTurn => "sin skills",
			skills: missing,
		});

		// ONE warn, naming the resolved path — never a throw, never a boot failure.
		const warns = warn.mock.calls.map((params) => params.join(" "));
		expect(warns).toEqual([`Skills directory not found: ${missing} (agents run without skills)`]);

		const answer = await h.runtime.ask("pregunta", "t-missing");
		expect(answer).toContain("sin skills");
		// The middleware still mounts and injects the empty-list block — the
		// accepted, already-warned state; the deny-write rule answers its
		// "create skills" invitation.
		const subSystem = systemOf(h.subagents.calls[0]);
		expect(subSystem).toContain("## Skills System");
		expect(subSystem).toContain("(No skills available yet. You can create skills in `/analysis/`)");
	});
});
