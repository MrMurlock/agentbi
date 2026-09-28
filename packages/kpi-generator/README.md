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

**The 30 is for the whole *run*, not for this function.** Pass a `CallBudget` (see `createCallBudget`)
and both stages of the server's boot share it: Stage A's worst case is 3 calls — one per ladder round at
`maxRetries: 2` — and Stage B's is `count x 3`, so `count` is bounded at 9 with zero headroom.
`llmCalls` / `llmAttempts` in a result are **that stage's own share**, measured as a delta across the
call, because a per-stage field reporting the run total would attribute one stage's calls to the other.

## Stage A -- the domain catalogue

`generateDomains` is the other half of the run, and it is the half that has to succeed: the catalogue is
the precondition for everything else, so a short catalogue is a hard failure rather than a smaller
layer. It proposes, validates each entry against `DomainDefinitionSchema` and against the count, turns
every rejection into a failure *with its reason*, and re-prompts on the same ladder. Transport failures
sit **outside** the ladder -- reported, not re-prompted, with the reserved call handed back. It writes
through `ConfigLoader.writeDomains` and touches no filesystem, which `surface.test.ts` enforces.

## There is no trigger here

Neither generator has a trigger, a `force`, or idempotence. Calling one costs money and calling it twice
costs twice. **The caller owns the "at most once" decision**, and the one that does is the server's boot:
it reads a one-bit presence flag beside the layer (`generated.log`) and consults it before calling. There
is no fingerprint, no marker file and no digest anywhere in this package or the app. See
`apps/server/src/boot.ts` before writing a second caller.

`skipped[].kind` is one of `unknown-domain`, `existing-id`, `schema`, `no-rows`, `complex`,
`transport`, `budget`, `bad-response` — the last is a *sustained* format failure, not one bad response,
because the retry ladder re-asks first.

Needs a live DuckDB file and a real `OPENCODE_API_KEY`; it does not run standalone.

Long form: `docs/stories/kpi-generation-package.md`, `docs/research/server-adoption-blockers.md` §6.4.
