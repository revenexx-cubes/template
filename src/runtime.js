// runtime.js — the Cube's function runtime entry, independent of the host.
//
// analytics-api starts a run by POSTing an execution whose JSON body is
//
//   {function, dataset, cursor, connection, settings, version, tenant}
//
// `function` is a key from cube.json `functions[]`; the module that answers it
// is functions/<key>.mjs, whose default export is
//
//   async function fetch({ dataset, cursor, connection, settings }) → { rows, cursor }
//
// The handler answers 200 {rows, cursor}, or a non-2xx {error} with a short
// message. It never echoes the connection's access token or a secret setting.
//
// The install form asks the Cube for the choices of a select setting with
// `options_from` (an ad account, a property) by POSTing
//
//   {options, connection, settings, version, tenant}
//
// `options` is the setting's `options_from.options`; the module that answers it
// is options/<key>.mjs, whose default export is
//
//   async function options({ connection, settings }) → [{ value, label, description? }]
//
// and the handler answers 200 {options: [...]}.

import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const KEY = /^[a-z][a-z0-9_]{0,62}$/
const MAX_MESSAGE = 300

export class RequestError extends Error {
  constructor (message, status = 400) {
    super(message)
    this.name = 'RequestError'
    this.status = status
  }
}

const cubes = new Map()

async function readCube (root) {
  if (!cubes.has(root)) {
    cubes.set(root, readFile(join(root, 'cube.json'), 'utf8').then(JSON.parse).catch((err) => {
      cubes.delete(root)
      throw err
    }))
  }
  return cubes.get(root)
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !Buffer.isBuffer(v)

/** The request body as an object, whatever shape the host hands it in. */
export function readBody (req) {
  if (isObject(req?.body)) return req.body
  const text = [req?.bodyText, req?.bodyRaw, req?.body].find((v) => typeof v === 'string')
  if (text === undefined || text.trim() === '') throw new RequestError('the request has no body')
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new RequestError('the request body is not JSON')
  }
  if (!isObject(body)) throw new RequestError('the request body is not a JSON object')
  return body
}

/** Check the payload's shape; returns the values the function gets. */
export function readPayload (body) {
  const { function: fn, dataset, cursor, connection, settings, options } = body
  if (options !== undefined && options !== null && (typeof options !== 'string' || !KEY.test(options))) throw new RequestError('options is not an options key')
  if (fn !== undefined && fn !== null && (typeof fn !== 'string' || !KEY.test(fn))) throw new RequestError('function is not a function key')
  if (dataset !== undefined && dataset !== null && (typeof dataset !== 'string' || !KEY.test(dataset))) throw new RequestError('dataset is not a dataset name')
  if (!(cursor === undefined || cursor === null || typeof cursor === 'string' || (typeof cursor === 'number' && Number.isFinite(cursor)))) throw new RequestError('cursor is not a string, a number or null')
  if (!(connection === undefined || connection === null || isObject(connection))) throw new RequestError('connection is not an object or null')
  if (!(settings === undefined || settings === null || isObject(settings))) throw new RequestError('settings is not an object')
  return {
    options: options ?? null,
    function: fn ?? null,
    dataset: dataset ?? null,
    cursor: cursor ?? null,
    connection: connection ?? null,
    settings: settings ?? {},
  }
}

/** The cube.json function entry the payload names. Without `function` (the
 *  runner before PE-1765) the one function filling `dataset` answers. */
export function resolveFunction (cube, payload) {
  const functions = Array.isArray(cube?.functions) ? cube.functions : []
  let fn
  if (payload.function) {
    fn = functions.find((f) => f?.key === payload.function)
    if (!fn) throw new RequestError(`unknown function '${payload.function}'`, 404)
    if (payload.dataset && fn.dataset !== payload.dataset) throw new RequestError(`function '${fn.key}' does not fill dataset '${payload.dataset}'`)
  } else {
    if (!payload.dataset) throw new RequestError('the request names no function and no dataset')
    const matches = functions.filter((f) => f?.dataset === payload.dataset)
    if (matches.length !== 1) throw new RequestError(`no single function fills dataset '${payload.dataset}'`, 404)
    fn = matches[0]
  }
  if (typeof fn.key !== 'string' || !KEY.test(fn.key)) throw new RequestError('cube.json names an invalid function key', 500)
  return fn
}

/** Import <dir>/<key>.mjs (functions/ or options/). The key is checked
 *  against the key pattern and against cube.json, and the path must stay
 *  inside that directory. */
async function loadModule (root, dirName, key, what) {
  if (!KEY.test(key)) throw new RequestError(`${what} is not a ${what} key`)
  const dir = resolve(root, dirName)
  const file = resolve(dir, `${key}.mjs`)
  if (!file.startsWith(dir + sep)) throw new RequestError(`${what} is not a ${what} key`)
  let mod
  try {
    mod = await import(pathToFileURL(file).href)
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && String(err.message).includes(file)) throw new RequestError(`${what} '${key}' has no module`, 500)
    throw err
  }
  if (typeof mod.default !== 'function') throw new RequestError(`${what} '${key}' exports no default function`, 500)
  return mod.default
}

/** Import functions/<key>.mjs. */
export function loadFunction (root, key) {
  return loadModule(root, 'functions', key, 'function')
}

/** Import options/<key>.mjs. */
export function loadOptions (root, key) {
  return loadModule(root, 'options', key, 'options')
}

/** The cube.json setting whose `options_from.options` is the key. */
export function resolveOptions (cube, key) {
  const settings = Array.isArray(cube?.settings) ? cube.settings : []
  const setting = settings.find((s) => s?.options_from?.options === key)
  if (!setting) throw new RequestError(`no setting takes its options from '${key}'`, 404)
  return setting
}

export const MAX_OPTIONS = 500
const MAX_OPTION_TEXT = 300

/** The options module's answer as [{value, label, description?}], or an error. */
export function checkOptions (result) {
  if (!Array.isArray(result)) throw new RequestError('the options did not return a list', 500)
  if (result.length > MAX_OPTIONS) throw new RequestError(`the options returned more than ${MAX_OPTIONS} choices`, 500)
  const text = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_OPTION_TEXT
  return result.map((o) => {
    if (!isObject(o) || !text(o.value) || !text(o.label)) throw new RequestError('the options returned a choice without a value and a label', 500)
    if (o.description !== undefined && o.description !== null && !(typeof o.description === 'string' && o.description.length <= MAX_OPTION_TEXT)) {
      throw new RequestError('the options returned a description that is not text', 500)
    }
    return o.description ? { value: o.value, label: o.label, description: o.description } : { value: o.value, label: o.label }
  })
}

/** The function's answer as {rows, cursor}, or an error. */
export function checkResult (result) {
  if (!isObject(result) || !Array.isArray(result.rows)) throw new RequestError('the function did not return {rows, cursor}', 500)
  if (!result.rows.every(isObject)) throw new RequestError('the function returned a row that is not an object', 500)
  const { cursor } = result
  if (!(cursor === undefined || cursor === null || typeof cursor === 'string' || (typeof cursor === 'number' && Number.isFinite(cursor)))) {
    throw new RequestError('the function returned a cursor that is not a string, a number or null', 500)
  }
  return { rows: result.rows, cursor: cursor ?? null }
}

/** Every value that must never leave the runtime: the access token and the
 *  values of `secret` settings. */
export function secretsOf (payload, cube) {
  const out = []
  const token = payload?.connection?.access_token
  if (typeof token === 'string' && token) out.push(token)
  for (const s of Array.isArray(cube?.settings) ? cube.settings : []) {
    const v = s?.type === 'secret' ? payload?.settings?.[s.key] : undefined
    if (typeof v === 'string' && v) out.push(v)
  }
  return out
}

export function redact (text, secrets = []) {
  let out = String(text ?? '')
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join('[redacted]')
  out = out
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/(access_token["'=:\s]+)[^\s&"',}]+/gi, '$1[redacted]')
  return out.length > MAX_MESSAGE ? out.slice(0, MAX_MESSAGE - 1) + '…' : out
}

function statusOf (err) {
  const s = err?.status
  if (err instanceof RequestError && Number.isInteger(s) && s >= 400 && s <= 599) return s
  if (err?.name === 'ProviderError') return 502
  return 500
}

/** An Appwrite-style handler: ({ req, res, log, error }) → res.json(...). */
export function createHandler ({ root }) {
  return async function handler ({ req, res, log = () => {}, error = () => {} }) {
    let payload
    let cube
    try {
      payload = readPayload(readBody(req))
      cube = await readCube(root)
      if (payload.options) {
        resolveOptions(cube, payload.options)
        const listOptions = await loadOptions(root, payload.options)
        const started = Date.now()
        const options = checkOptions(await listOptions({ connection: payload.connection, settings: payload.settings }))
        log(`options ${payload.options}: ${options.length} choices in ${Date.now() - started} ms`)
        return res.json({ options })
      }
      const fn = resolveFunction(cube, payload)
      const fetchRows = await loadFunction(root, fn.key)
      const started = Date.now()
      const result = checkResult(await fetchRows({
        dataset: fn.dataset,
        cursor: payload.cursor,
        connection: payload.connection,
        settings: payload.settings,
      }))
      log(`${fn.key}: ${result.rows.length} rows in ${Date.now() - started} ms, cursor ${JSON.stringify(result.cursor)}`)
      return res.json(result)
    } catch (err) {
      const status = statusOf(err)
      const message = redact(err?.message || 'the function failed', secretsOf(payload, cube))
      error(`${status} ${message}`)
      return res.json({ error: message }, status)
    }
  }
}
