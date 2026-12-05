# Changelog

All notable changes to this Cube. The format is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the Cube uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html) — the version in
`cube.json` is the one the registry records, and a version can be released only once. Every
entry names its Linear issue.

## [0.1.0] — unreleased

### Added

- The template: six contract files, an example shared dataset from `data/targets.csv`, a
  metric, a derived metric over `orders.revenue_net`, a report and a dashboard;
  `scripts/cube.mjs` with vendored schemas; `scripts/init.mjs`; CI.
- Runtime entry for Cube functions (PE-1765): `src/main.js` reads the execution body
  `{function, dataset, cursor, connection, settings, version, tenant}`, imports
  `functions/<key>.mjs` for a key declared in `cube.json`, answers `{rows, cursor}` or a short
  error without the token; `lib/window.mjs` (90-day backfill, three-day re-read, time budget)
  and `lib/http.mjs` (retries on 429/5xx, provider errors); tests with `node --test`.
- Choices for a select setting from the Cube's code (PE-1765): `options_from` in
  `cube.schema.json`, a body `{options, connection, settings}` answered by
  `options/<key>.mjs` as `{options: [{value, label, description?}]}`, and a validator check
  that the connection is declared.

### Open

- analytics-api appends on a run with a cursor. A function that re-reads days (late
  conversions) needs the writer to replace the rows of the days it returns, or the re-read
  days are counted twice.
