# config

The metric layer's contract and the reader/writer of its layout: the KPI and domain schemas, cross-file
validation, SQL safety, and the two verbs `get` and `write`.

## Reading

```ts
import { ConfigLoader } from "config";

const loader = new ConfigLoader("/abs/path/to/config/kpis");
const { domains, kpis } = await loader.get();

console.log(domains.map((domain) => domain.id));
console.log(kpis.map((kpi) => kpi.id));
```

The root is **yours to name**: there is no default path and no singleton, so construct one per process.
`get()` reads disk once and memory after that — no `reload`, no `clearCache`. It throws only when
domains *and* KPIs are both empty; 6 domains and 0 KPIs loads fine, and that is the normal cold start.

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

Long form: `docs/stories/kpi-generation-package.md`, `docs/research/server-adoption-blockers.md`.
