# kpi-generator

The metric layer's LLM half: it builds a data context from the operational database, asks a model to
propose KPIs per domain, **executes every proposal's SQL against the real data**, feeds the engine's
own error text back for up to 3 attempts, and commits what returns rows through `ConfigLoader.write`.

## Calling it

```ts
import { ConfigLoader } from "config";
import { createSessionId, createZenClient, generateKPIs } from "kpi-generator";

const configLoader = new ConfigLoader("/abs/path/to/config/kpis");
const llm = createZenClient({ sessionId: createSessionId() }); // reads OPENCODE_API_KEY

// `data` is a DataIntegration (from "data-integration") holding the DuckDB connection
const result = await generateKPIs({ data, configLoader, llm });

console.log(result.written);   // ids committed, in commit order
console.log(result.skipped);   // { kind, id, reason } — kind is one of 8 SkipKind values
console.log(result.summary);
```

`data` is the only piece the package cannot build for you. Defaults: `maxRetries` 2 (so 3 attempts per
candidate), `maxCalls` 30 for the whole run, `maxKPIsPerDomain` 5. Both bare specifiers above name
workspace packages only from inside this repo; `"config"` also names an unrelated npm package.

**This function has no trigger, no `force` and no idempotence. Calling it costs money and calling it
twice costs twice.** Nothing here stops a second run, so **the caller owns the "at most once per data
state" decision.** The command that gets this right is `bun run db:ops:import` from the repo root: it
fingerprints the database the import just wrote and compares it with a marker. See
`apps/server/src/services/import-composition.ts` before writing a second caller.

`skipped[].kind` is one of `unknown-domain`, `existing-id`, `schema`, `no-rows`, `complex`,
`transport`, `budget`, `bad-response` — the last is a *sustained* format failure, not one bad response,
because the retry ladder re-asks first.

Needs a live DuckDB file and a real `OPENCODE_API_KEY`; it does not run standalone.

Long form: `docs/stories/kpi-generation-package.md`, `docs/research/server-adoption-blockers.md` §6.4.
