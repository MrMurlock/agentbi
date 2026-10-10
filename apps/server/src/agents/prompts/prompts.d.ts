/**
 * Ambient module info for the prompt template files.
 *
 * Bun's text import attribute — `import text from "./x.md" with { type: "text" }`
 * — needs no runtime path resolution and introduces no `import.meta` (gate G1
 * safe); the only accommodation is this one declaration: without it TypeScript
 * has no module shape for `.md` and the typecheck fails loudly, which is the
 * fail-loud posture, not a workaround.
 */
declare module "*.md" {
	const text: string;
	export default text;
}
