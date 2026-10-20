# config

The metric layer's contract and the reader/writer of its layout: the KPI and domain schemas, the
root's `conf.yaml`, cross-file validation, SQL safety, and the three verbs `get`, `write` and
`writeDomains`.

## Reading

```ts
import { ConfigLoader } from "config";

const loader = new ConfigLoader("/abs/path/to/config/kpis");
const { conf, domains, kpis } = await loader.get();

console.log(conf?.domains.count); // the seed, or undefined when conf.yaml is absent
console.log(domains.map((domain) => domain.id));
console.log(kpis.map((kpi) => kpi.id));
```

The root is **yours to name**: there is no default path and no singleton, so construct one per process.
`get()` reads disk once and memory after that — no `reload`, no `clearCache`. It throws when domains
*and* KPIs are both empty. That throw is a fact about the layer, and reading it as the cold-start
signal is the **caller's** decision: 6 domains and 0 KPIs is a layer mid-generation and loads fine.

`conf.yaml` is the conf root's global configuration — a seed for generation, not part of the generated
layer. It is **optional**: absent means `conf: null`, never an error, and this package never writes
one for you. The only two knobs are `domains.count` (1–9) and an optional `domains.names`; the LLM
model and chat language stay in the environment, because `.env` already owns them.

**Conf seating (config-folder card, slice 1):** the constructor takes an optional second parameter,
`new ConfigLoader(configPath, confRoot = configPath)` — conf reads at `join(confRoot, "conf.yaml")`
(at `getConf`, `get`, and inside both write verbs' staged/memo paths) while the layer layout —
`domains/`, `kpis/`, staging, the backup — stays on `configPath`. Defaulted callers see the exact
pre-slice behavior (conf beside the layer); the app seats conf in the CONFIG FOLDER `data/config`,
one level above the layer, mirroring the class header's geometry (`config-loader.ts`).

The bare `"config"` specifier is this package inside the workspace, and it also names an unrelated npm
package — import it from within the repo, or you will get that one instead.

## Writing

`write()` validates the complete post-commit layout on a staged replica before touching the real root,
so a rejected layout leaves it untouched. It returns `{ written, failed }`: a candidate the layout
cannot accept lands in `failed` and the batch carries on, except a KPI naming an undeclared `domain`,
which throws.

```ts
const { written, failed } = await loader.write([
	{
		id: "revenue_by_month",
		domain: "comercial",
		name: "Revenue by month",
		description: "Monthly revenue, by calendar month.",
		sqlQuery: "SELECT month, sum(total) AS revenue FROM orders GROUP BY month",
		outputFormat: "timeSeries",
		visualizationType: "line",
		unit: "USD",
	},
]);
```

An `id` is a `snake_case` slug matching `^[a-z][a-z0-9]*(_[a-z0-9]+)*$`, 1–64 chars, and it is
**hard-rejected rather than normalized** — `Revenue Total` is an error, not a repair.

`writeDomains(domains)` commits the **whole** catalogue, replacing whatever is there: a domain the new
proposal omits does not survive, because a catalogue is a whole rather than a per-id merge. It takes
the same result shape, but there is no partly-committed outcome — a batch carrying an invalid
definition throws having written nothing, so `failed` is always empty. `write()` still requires a
catalogue to exist first.

Long form: `docs/stories/kpi-generation-package.md`, `docs/research/server-adoption-blockers.md`.
