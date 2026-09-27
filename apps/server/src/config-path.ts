/**
 * The metric-layer root this app owns.
 *
 * The metric layer is a workspace package with no opinion about where it lives;
 * the app that serves it says. Resolved from this module's own URL so it is the
 * same directory whatever the process's cwd is.
 *
 * This module is the app's **only** statement of where the layer is. `main.ts`
 * reads through it and `import-ops-data.ts` writes through it, in two separate
 * processes; two spellings of the same directory would let the process that
 * serves KPIs and the process that generates them read and write different
 * layers without either noticing.
 */

import { fileURLToPath } from "node:url";

export const CONFIG_PATH = fileURLToPath(new URL("../config/kpis", import.meta.url));
