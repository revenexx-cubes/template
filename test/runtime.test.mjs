import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHandler, readBody, readPayload, resolveFunction, redact, loadFunction, RequestError } from '../src/runtime.js'

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'runtime')
const handler = createHandler({ root })
const TOKEN = 'ya29.super-secret-token-value'

function fakeRes () {
  const out = { body: undefined, status: undefined }
  return { out, json: (body, status = 200) => { out.body = body; out.status = status; return out } }
}

async function call (body, req = { bodyText: JSON.stringify(body) }) {
  const res = fakeRes()
  const logs = []
  await handler({ req, res, log: (m) => logs.push(m), error: (m) => logs.push(m) })
  return { ...res.out, logs }
}

const payload = (over = {}) => ({
  function: 'echo',
  dataset: 'things',
  cursor: '2026-12-01',
  connection: { key: 'acc', provider: 'google', account_id: '1', access_token: TOKEN, expires_at: null, scopes: [] },
  settings: { account_id: '42', api_secret: 'hush-hush-secret' },
  version: '1.0.0',
  tenant: 't1',
  ...over,
})

test('calls functions/<key>.mjs with dataset, cursor, connection, settings and answers {rows, cursor}', async () => {
  const r = await call(payload())
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, {
    rows: [{ dataset: 'things', cursor: '2026-12-01', provider: 'google', account_id: '42', extra: '' }],
    cursor: 'next',
  })
})

test('accepts a parsed body, bodyRaw and a string body', async () => {
  for (const req of [{ body: payload() }, { bodyRaw: JSON.stringify(payload()) }, { body: JSON.stringify(payload()) }]) {
    const r = await call(null, req)
    assert.equal(r.status, 200)
  }
})

test('without `function` the one function filling the dataset answers', async () => {
  const r = await call(payload({ function: undefined }))
  assert.equal(r.status, 200)
  assert.equal(r.body.rows[0].dataset, 'things')
})

test('defaults: cursor null, connection null, settings {}', async () => {
  const r = await call({ function: 'echo' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.rows[0], { dataset: 'things', cursor: null, provider: null, account_id: null, extra: '' })
})

test('refuses unknown keys and path tricks', async () => {
  for (const fn of ['nope', '../src/main', 'echo.mjs', '__proto__', 'constructor', 'ECHO', '/etc/passwd', 'a/b']) {
    const r = await call(payload({ function: fn }))
    assert.ok(r.status === 400 || r.status === 404, `${fn} → ${r.status}`)
    assert.ok(r.body.error)
  }
})

test('refuses a function that does not fill the named dataset', async () => {
  const r = await call(payload({ dataset: 'boom_rows' }))
  assert.equal(r.status, 400)
})

test('refuses malformed bodies', async () => {
  assert.equal((await call(null, { bodyText: '' })).status, 400)
  assert.equal((await call(null, { bodyText: 'not json' })).status, 400)
  assert.equal((await call(null, { bodyText: '[1,2]' })).status, 400)
  assert.equal((await call(payload({ cursor: { a: 1 } }))).status, 400)
  assert.equal((await call(payload({ settings: [] }))).status, 400)
  assert.equal((await call(payload({ connection: 'x' }))).status, 400)
})

test('a failing function answers 500 without the token or a secret setting', async () => {
  const r = await call(payload({ function: 'boom', dataset: 'boom_rows' }))
  assert.equal(r.status, 500)
  const all = JSON.stringify(r)
  assert.ok(!all.includes(TOKEN), 'token leaked')
  assert.ok(!all.includes('hush-hush-secret'), 'secret leaked')
  assert.match(r.body.error, /\[redacted\]/)
})

test('a provider error answers 502', async () => {
  const r = await call(payload({ function: 'provider_down', dataset: 'provider_rows' }))
  assert.equal(r.status, 502)
  assert.match(r.body.error, /example answered 503/)
})

test('a result that is not {rows, cursor} answers 500', async () => {
  const r = await call(payload({ function: 'bad_result', dataset: 'bad_rows' }))
  assert.equal(r.status, 500)
  assert.match(r.body.error, /rows, cursor/)
})

test('a module without default export or without file answers 500', async () => {
  assert.equal((await call(payload({ function: 'no_default', dataset: 'no_default_rows' }))).status, 500)
  assert.equal((await call(payload({ function: 'missing', dataset: 'missing_rows' }))).status, 500)
})

test('loadFunction refuses a key that is not a key', async () => {
  await assert.rejects(loadFunction(root, '../x'), RequestError)
})

test('redact removes tokens, bearer values and access_token parameters', () => {
  assert.equal(redact('token abcd1234 here', ['abcd1234']), 'token [redacted] here')
  assert.equal(redact('Authorization: Bearer abc.def-ghi'), 'Authorization: Bearer [redacted]')
  assert.equal(redact('https://x/?access_token=EAAB123&a=1'), 'https://x/?access_token=[redacted]&a=1')
  assert.ok(redact('x'.repeat(1000)).length <= 300)
})

test('readBody, readPayload and resolveFunction', () => {
  assert.deepEqual(readBody({ body: { a: 1 } }), { a: 1 })
  assert.throws(() => readBody({}), RequestError)
  assert.deepEqual(readPayload({}), { function: null, dataset: null, cursor: null, connection: null, settings: {} })
  assert.throws(() => resolveFunction({ functions: [] }, readPayload({})), RequestError)
})

test('src/main.js exports the handler for the Cube root', async () => {
  const main = (await import('../src/main.js')).default
  assert.equal(typeof main, 'function')
  const res = fakeRes()
  await main({ req: { bodyText: JSON.stringify({ function: 'nope' }) }, res })
  assert.equal(res.out.status, 404)
})
