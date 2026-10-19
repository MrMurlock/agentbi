#!/usr/bin/env node
// Mechanical tripwire for docs/stories/frontend-css-asset-mismatch.md (slice 1).
//
// The bug this guards against: build/index.html referenced an immutable css asset
// the bundler never emitted (`_layout.<hash>.css` while only `0.<same-hash>.css`
// shipped), so the served SPA loaded unstyled. Every /_app/immutable/** asset
// referenced by index.html must exist in the emitted tree.
//
// Usage: node docker/check-immutable-assets.mjs [buildDir]   (default: apps/frontend/build)
// Exit 0 = every reference resolves; exit 1 = dangling reference(s), named.
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const buildDir = resolve(process.argv[2] ?? "apps/frontend/build");
const indexPath = join(buildDir, "index.html");
if (!existsSync(indexPath)) {
	console.error(`FAIL: no index.html at ${indexPath}`);
	process.exit(1);
}
const html = readFileSync(indexPath, "utf8");
const refs = [...new Set(html.match(/\/_app\/immutable\/[A-Za-z0-9._/-]+/g) ?? [])];
if (refs.length === 0) {
	console.error(`FAIL: no immutable asset references in ${indexPath}`);
	process.exit(1);
}
const missing = refs.filter((r) => !existsSync(join(buildDir, r)));
if (missing.length === 0) {
	console.log(`OK: all ${refs.length} immutable asset references in index.html resolve.`);
	process.exit(0);
}
const assetDir = join(buildDir, "_app/immutable/assets");
const emitted = existsSync(assetDir)
	? readdirSync(assetDir).filter((f) => statSync(join(assetDir, f)).isFile())
	: [];
console.error(`FAIL: ${missing.length} referenced immutable asset(s) missing from ${buildDir}:`);
for (const m of missing) console.error(`  - ${m}`);
console.error(`emitted assets/: ${emitted.join(", ") || "(none)"}`);
process.exit(1);
