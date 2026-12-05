# template

**revenexx Analytics Studio — the Cube template.** A Cube brings data and numbers into the
Analytics Studio rather than screens: a file in its release, rows a function fetches, or rows
read through a connection the tenant authorises — and the metrics, reports and dashboards
built on them. It never ships SQL.

## Start a Cube from it

```bash
gh repo create <owner>/<name> --template revenexx-cubes/template --private --clone
cd <name>
node scripts/init.mjs <name> --title-en "<English title>" --title-de "<deutscher Titel>"
npm install
npm run validate
```

`init.mjs` writes the identity into `cube.json`, `package.json`, `catalog-info.yaml`,
`mkdocs.yml` and the docs, then deletes itself. The name must not be an installed app's name
(the registry refuses it) and is the namespace of every catalog key the Cube adds.

Then replace the example — `targets` dataset, `target` and `target_attainment` metrics, the
`targets` report and dashboard, `data/targets.csv` — with the Cube's own, and fill in
`README.md`, `CLAUDE.md` and `docs/index.md`.

## The files

| File | Schema | Holds |
| --- | --- | --- |
| `cube.json` | `cube.schema.json` | identity, `requires`, `connections`, `settings`, `data[]`, `functions[]` |
| `analytics.json` | `analytics.schema.json` (v2) | the datasets: `scope` shared/tenant, `source` file/function/connection, columns |
| `metrics.json` | `metrics.schema.json` | dimensions and metrics — aggregations over a dataset, or formulas over metrics |
| `reports.json` | `reports.schema.json` | reports as blocks |
| `dashboards.json` | `dashboards.schema.json` | dashboards on a 12-column grid |
| `billing.json` | `billing.schema.json` | price and marketplace listing |
| `data/*.csv` | — | file datasets, one file per dataset, header = declared columns |

A Cube with no data of its own (like `core`) leaves out `analytics.json` and `data/`.

## Functions and the runtime entry

A Cube whose datasets are filled by functions runs on the platform function runtime (Node,
one runtime per Cube, PE-1765). The repo carries everything the runtime needs:

| | |
| --- | --- |
| Entrypoint | `src/main.js` (Appwrite-style `export default async ({ req, res, log, error })`) |
| Install command | `npm ci --omit=dev` (the Cube has no runtime dependencies; dev dependencies are the validator's) |
| Node | 22 or newer (`engines`) |
| Functions | `functions/<key>.mjs`, one per `cube.json` `functions[]` entry |
| Shared helpers | `lib/window.mjs` (days to read, cursor, time budget), `lib/http.mjs` (retries, provider errors) |

`cube.schema.json` has no field for an entrypoint or a build command (`additionalProperties:
false`), so they are fixed by convention: **every Cube uses `src/main.js` and
`npm ci --omit=dev`**. The platform should configure them for every Cube runtime rather than
read them from `cube.json`.

### Request

analytics-api POSTs an execution whose JSON body is

```json
{ "function": "sync_spend", "dataset": "ad_spend", "cursor": "2026-12-04",
  "connection": { "key": "google", "provider": "google", "account_id": "…", "access_token": "…",
                  "expires_at": "…", "scopes": ["…"] },
  "settings": { "customer_id": "123-456-7890" }, "version": "1.0.0", "tenant": "…" }
```

`function` is a key from `cube.json` `functions[]`. Without it (the runner before PE-1765) the
one function that fills `dataset` answers. `connection` is null for a dataset without one.

### What the entry does

1. Reads the body (`req.body` object, or `bodyText`/`bodyRaw`/string body as JSON).
2. Checks `function` against the key pattern **and** against `cube.json`; a key that is not
   declared, or that would leave `functions/`, is refused (404/400). A `dataset` that the
   function does not fill is refused (400).
3. Imports `functions/<key>.mjs` and calls its default export with
   `{dataset, cursor, connection, settings}`.
4. Answers `200 {rows, cursor}`; `cursor` is a string, a number or null.

Errors answer `{error: "<short message>"}`: 400/404 for a bad request, 502 when the provider
API failed (`ProviderError`), 500 for anything else. The message is cut to 300 characters and
never carries the access token, a `secret` setting, a bearer value or an `access_token`
parameter.

### Writing a function

```js
// functions/sync_spend.mjs
import { readWindow } from '../lib/window.mjs'
import { requestJson, accessToken } from '../lib/http.mjs'

export default async function fetch ({ dataset, cursor, connection, settings }) {
  const token = accessToken(connection, 'google')
  return readWindow({
    cursor, chunkDays: 30, budgetMs: 90_000,
    fetchChunk: async ({ from, to }, { deadline }) => { /* call the API, map to rows */ return [] },
  })
}
```

`readWindow` reads 90 days on the first run and, after that, the three days up to the cursor
again plus every day since. It stops starting new chunks when the time budget is spent and
returns the last day it read as the cursor, so a run ends inside the function's `timeout`.

**A run with a cursor appends** in analytics-api today (`cube_data.write`, plain `INSERT`).
Re-reading three days therefore needs the platform to replace the rows of the days a run
returns (or upsert on a key) — see the open question in `CHANGELOG.md`.

## Development

```bash
npm test                  # unit tests (node --test) + validate
npm run validate          # schemas (vendored, offline) + release rules + references
npm run validate:online   # the same against https://schemas.revenexx.com
npm run bundle            # dist/release.json — the body for POST /cubes/releases
```

`test/catalog.json` lists the metric and dimension keys of the apps in `requires`; record it
with the workspace's `skills/validate-cube/scripts/catalog-snapshot.mjs`. `scripts/cube.mjs`
is a copy of the workspace validator; refresh it from there, never edit it here.
