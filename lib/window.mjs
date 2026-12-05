// window.mjs — which days a daily sync reads, and how it stops in time.
//
// Cursor: the last day (YYYY-MM-DD) a run returned rows for. The first run
// (no cursor) reads BACKFILL_DAYS up to today; every later run reads again the
// LOOKBACK_DAYS up to and including the cursor day (late conversions, today's
// partial numbers), then on to today. Days are UTC calendar days.

export const BACKFILL_DAYS = 90
export const LOOKBACK_DAYS = 3

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000

export function isDay (s) {
  if (typeof s !== 'string' || !ISO_DAY.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

export function today (now = new Date()) {
  return new Date(now).toISOString().slice(0, 10)
}

export function addDays (day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
}

export function daysBetween (from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)
}

/** {from, to, first}: the days this run reads. An unreadable cursor is an
 *  error, not a fresh backfill: a run with a cursor appends, and reading
 *  90 days again would write them twice. */
export function syncWindow (cursor, { now = new Date(), backfillDays = BACKFILL_DAYS, lookbackDays = LOOKBACK_DAYS } = {}) {
  const to = today(now)
  if (cursor === null || cursor === undefined) return { from: addDays(to, -(backfillDays - 1)), to, first: true }
  if (!isDay(cursor)) throw new Error('the cursor is not a day (YYYY-MM-DD); reset the dataset to start over')
  let from = addDays(cursor, -(lookbackDays - 1))
  if (from > to) from = to
  return { from, to, first: false }
}

/** Consecutive [from, to] pieces of at most `size` days. */
export function chunks (from, to, size) {
  const out = []
  for (let start = from; start <= to; start = addDays(start, size)) {
    const end = addDays(start, size - 1)
    out.push({ from: start, to: end < to ? end : to })
  }
  return out
}

/**
 * Read the window chunk by chunk, oldest first, and stop starting new chunks
 * once `budgetMs` is spent, so a run ends before the platform's timeout. The
 * cursor is the last day of the last chunk read; the next run goes on from
 * there. `fetchChunk({from, to}, {deadline})` returns rows.
 */
export async function readWindow ({ cursor, chunkDays, budgetMs, fetchChunk, now = new Date(), clock = Date.now, ...opts }) {
  const win = syncWindow(cursor, { now, ...opts })
  const started = clock()
  const deadline = started + budgetMs
  const rows = []
  let last = null
  for (const c of chunks(win.from, win.to, chunkDays)) {
    if (last !== null && clock() >= deadline) break
    const got = await fetchChunk(c, { deadline })
    for (const r of got) rows.push(r)
    last = c.to
  }
  return { rows, cursor: last ?? (cursor ?? null), window: win }
}
