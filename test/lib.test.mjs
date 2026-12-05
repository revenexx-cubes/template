import { test } from 'node:test'
import assert from 'node:assert/strict'
import { syncWindow, chunks, readWindow, addDays, isDay, BACKFILL_DAYS } from '../lib/window.mjs'
import { requestJson, ProviderError, accessToken, messageOf } from '../lib/http.mjs'

const NOW = new Date('2026-12-05T04:00:00Z')

test('first run backfills 90 days up to today', () => {
  const w = syncWindow(null, { now: NOW })
  assert.deepEqual(w, { from: '2026-09-07', to: '2026-12-05', first: true })
  assert.equal(chunks(w.from, w.to, 1).length, BACKFILL_DAYS)
})

test('a later run reads the three days up to the cursor again', () => {
  assert.deepEqual(syncWindow('2026-12-04', { now: NOW }), { from: '2026-12-02', to: '2026-12-05', first: false })
  // after a pause it closes the gap
  assert.deepEqual(syncWindow('2026-11-20', { now: NOW }), { from: '2026-11-18', to: '2026-12-05', first: false })
  // a cursor in the future never reads backwards past today
  assert.deepEqual(syncWindow('2026-12-20', { now: NOW }), { from: '2026-12-05', to: '2026-12-05', first: false })
})

test('an unreadable cursor is an error, not a second backfill', () => {
  assert.throws(() => syncWindow('yesterday', { now: NOW }), /cursor/)
  assert.throws(() => syncWindow('2026-02-30', { now: NOW }), /cursor/)
  assert.throws(() => syncWindow(17, { now: NOW }), /cursor/)
})

test('chunks cover the range exactly', () => {
  assert.deepEqual(chunks('2026-12-01', '2026-12-05', 2), [
    { from: '2026-12-01', to: '2026-12-02' }, { from: '2026-12-03', to: '2026-12-04' }, { from: '2026-12-05', to: '2026-12-05' },
  ])
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.ok(isDay('2028-02-29') && !isDay('2027-02-29'))
})

test('readWindow stops starting chunks when the budget is spent and returns the last day read', async () => {
  let t = 0
  const seen = []
  const out = await readWindow({
    cursor: null, now: NOW, chunkDays: 30, budgetMs: 100, clock: () => t,
    fetchChunk: async (c) => { seen.push(c); t += 80; return [{ day: c.from }] },
  })
  assert.equal(seen.length, 2)
  assert.equal(out.cursor, seen[1].to)
  assert.equal(out.rows.length, 2)
})

test('readWindow reads the whole window within the budget', async () => {
  const out = await readWindow({ cursor: '2026-12-04', now: NOW, chunkDays: 30, budgetMs: 1000, fetchChunk: async () => [] })
  assert.equal(out.cursor, '2026-12-05')
})

function fakeFetch (answers) {
  const calls = []
  const fn = async (url, init) => {
    calls.push({ url, init })
    const a = answers.shift()
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status ?? 200, headers: a.headers ?? {} })
  }
  fn.calls = calls
  return fn
}

test('requestJson retries 429 with Retry-After, then succeeds', async () => {
  const waits = []
  const f = fakeFetch([{ status: 429, body: { error: { message: 'slow down' } }, headers: { 'retry-after': '2' } }, { body: { ok: true } }])
  const out = await requestJson('https://x', { provider: 'p', fetchImpl: f, sleep: async (ms) => waits.push(ms) })
  assert.deepEqual(out, { ok: true })
  assert.deepEqual(waits, [2000])
})

test('requestJson gives up after the retries and says what the provider said', async () => {
  const f = fakeFetch(Array.from({ length: 3 }, () => ({ status: 503, body: { error: { message: 'down' } } })))
  await assert.rejects(
    requestJson('https://x', { provider: 'p', fetchImpl: f, retries: 2, sleep: async () => {} }),
    (err) => err instanceof ProviderError && err.status === 503 && /p answered 503: down/.test(err.message),
  )
  assert.equal(f.calls.length, 3)
})

test('requestJson does not retry a 400 and never waits past the deadline', async () => {
  const f = fakeFetch([{ status: 400, body: { message: 'bad' } }])
  await assert.rejects(requestJson('https://x', { provider: 'p', fetchImpl: f }), /answered 400: bad/)
  const g = fakeFetch([{ status: 429, body: {}, headers: { 'retry-after': '20' } }])
  await assert.rejects(requestJson('https://x', { provider: 'p', fetchImpl: g, deadline: Date.now() + 1000, sleep: async () => {} }), /answered 429/)
  assert.equal(g.calls.length, 1)
})

test('messageOf reads the usual error shapes', () => {
  assert.equal(messageOf([{ error: { message: 'a' } }]), 'a')
  assert.equal(messageOf({ message: 'b' }), 'b')
  assert.equal(messageOf(null, 'plain'), 'plain')
})

test('accessToken refuses a missing or expired token', () => {
  assert.throws(() => accessToken(null, 'google'), /no google connection/)
  assert.throws(() => accessToken({ access_token: 'x', expires_at: '2020-01-01T00:00:00Z' }, 'meta'), /expired/)
  assert.throws(() => accessToken({ access_token: 'x', expires_at: 1577836800 }, 'meta'), /expired/)
  assert.equal(accessToken({ access_token: 'x', expires_at: null }, 'meta'), 'x')
})
