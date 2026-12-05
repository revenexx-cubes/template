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
  assert.deepEqual(readPayload({}), { options: null, function: null, dataset: null, cursor: null, connection: null, settings: {} })
  assert.throws(() => resolveFunction({ functions: [] }, readPayload({})), RequestError)
})

test('src/main.js exports the handler for the Cube root', async () => {
  const main = (await import('../src/main.js')).default
  assert.equal(typeof main, 'function')
  const res = fakeRes()
  await main({ req: { bodyText: JSON.stringify({ function: 'nope' }) }, res })
  assert.equal(res.out.status, 404)
})

// ---- options (PE-1765): the choices of a select setting with options_from

const optionsBody = (over = {}) => ({
  options: 'accounts',
  connection: { key: 'acc', provider: 'google', account_id: '1', access_token: TOKEN, expires_at: null, scopes: [] },
  settings: { region: 'eu' },
  version: '1.0.0',
  tenant: 't1',
  ...over,
})

test('options/<key>.mjs answers {options} for a setting that takes its choices from it', async () => {
  const r = await call(optionsBody())
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, {
    options: [
      { value: '1', label: 'Account one (google)' },
      { value: '2', label: 'Account two', description: 'eu' },
    ],
  })
  assert.ok(r.logs.some((l) => l.startsWith('options accounts: 2 choices')))
})

test('options wins over function and dataset', async () => {
  const r = await call(optionsBody({ function: 'echo', dataset: 'things' }))
  assert.equal(r.status, 200)
  assert.ok(Array.isArray(r.body.options))
})

test('an options key no setting names is 404', async () => {
  const r = await call(optionsBody({ options: 'nobody' }))
  assert.equal(r.status, 404)
  assert.match(r.body.error, /no setting takes its options from 'nobody'/)
})

test('an options key that is not a key is refused', async () => {
  for (const options of ['../functions/echo', 'Accounts', 7]) {
    const r = await call(optionsBody({ options }))
    assert.equal(r.status, 400)
  }
})

test('a missing options module and a bad answer are 500', async () => {
  const absent = await call(optionsBody({ options: 'absent' }))
  assert.equal(absent.status, 500)
  assert.match(absent.body.error, /options 'absent' has no module/)
  const bad = await call(optionsBody({ options: 'bad' }))
  assert.equal(bad.status, 500)
  assert.match(bad.body.error, /without a value and a label/)
})

test('a provider failure listing options is 502 and never echoes the token', async () => {
  const r = await call(optionsBody({ connection: { key: 'acc', provider: 'google', access_token: 'fail' } }))
  assert.equal(r.status, 502)
  const r2 = await call(optionsBody({ connection: { key: 'acc', provider: 'google', access_token: TOKEN } }))
  assert.equal(r2.status, 200)
  assert.ok(!JSON.stringify(r2).includes(TOKEN))
})

test('checkOptions bounds the list and keeps only value, label and description', async () => {
  const { checkOptions, MAX_OPTIONS } = await import('../src/runtime.js')
  assert.deepEqual(checkOptions([{ value: 'a', label: 'A', extra: 'x' }]), [{ value: 'a', label: 'A' }])
  assert.throws(() => checkOptions({}), /did not return a list/)
  assert.throws(() => checkOptions(Array.from({ length: MAX_OPTIONS + 1 }, (_, i) => ({ value: String(i), label: 'x' }))), /more than/)
  assert.throws(() => checkOptions([{ value: 'a', label: 'A', description: 5 }]), /description/)
})
