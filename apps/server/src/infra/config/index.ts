import { loadConfig } from "./resolve";
import { resolve } from "node:path";
import { env } from "./env";

const CONFIG_PATH = resolve(import.meta.dirname, "../../../config/server.yaml");
const config = loadConfig<typeof import("./schema").configSchema>(CONFIG_PATH);

export { config, env };