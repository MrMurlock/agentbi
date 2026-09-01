import { YAML } from "bun";
import { readFileSync } from "node:fs";
import { env } from "./env";

function resolveEnvVars(value: unknown): unknown {
	if (typeof value === "string") {
		const resolved = value.replace(/\$\{([^}]+)\}/g, (_, envVar) => {
			const envValue = env[envVar as keyof typeof env];
			if (envValue === undefined) {
				throw new Error(`Environment variable ${envVar} is not defined`);
			}
			return String(envValue);
		});
		if (resolved === "true") return true;
		if (resolved === "false") return false;
		return resolved;
	}
	if (Array.isArray(value)) {
		return value.map(resolveEnvVars);
	}
	if (value !== null && typeof value === "object") {
		const result: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			result[k] = resolveEnvVars(v);
		}
		return result;
	}
	return value;
}

export function loadConfig<T>(path: string): T {
	const raw = readFileSync(path, "utf-8");
	const parsed = YAML.parse(raw);
	return resolveEnvVars(parsed) as T;
}