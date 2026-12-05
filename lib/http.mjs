// http.mjs — JSON requests to a provider API with retries on rate limits and
// server errors, bounded by the run's deadline. Errors carry the provider's
// status and a short message, never the request's headers or URL.

export class ProviderError extends Error {
  constructor (provider, status, message) {
    super(`${provider} answered ${status}: ${message}`)
    this.name = 'ProviderError'
    this.provider = provider
    this.status = status
  }
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504])
const MAX_WAIT_MS = 30_000
const REQUEST_TIMEOUT_MS = 60_000

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** The provider's own error message, short. */
export function messageOf (json, text) {
  const first = Array.isArray(json) ? json[0] : json
  const m = first?.error?.message ?? first?.message ?? first?.error_description ?? (typeof first?.error === 'string' ? first.error : null)
  return String(m ?? text ?? 'no message').replace(/\s+/g, ' ').slice(0, 200)
}

function waitFor (res, attempt) {
  const header = res.headers?.get?.('retry-after')
  const seconds = header !== null && header !== undefined && header !== '' ? Number(header) : NaN
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_WAIT_MS)
  return Math.min(1000 * 2 ** attempt, MAX_WAIT_MS)
}

/**
 * fetch → parsed JSON. Retries `retries` times on 429/5xx (and whatever
 * `retryable(status, json)` says) with Retry-After or exponential backoff, but
 * never past `deadline` (epoch ms).
 */
export async function requestJson (url, {
  provider, method = 'GET', headers = {}, body, deadline = Infinity, retries = 4,
  retryable = () => false, sleep = realSleep, fetchImpl = globalThis.fetch,
} = {}) {
  for (let attempt = 0; ; attempt++) {
    const left = deadline - Date.now()
    if (left <= 0) throw new ProviderError(provider, 'timeout', 'the run ran out of time before the request')
    let res
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
        signal: AbortSignal.timeout(Math.min(left, REQUEST_TIMEOUT_MS)),
      })
    } catch (err) {
      const reason = err?.name === 'TimeoutError' ? 'the request timed out' : 'the request failed'
      if (attempt < retries && Date.now() + 1000 < deadline) { await sleep(1000 * 2 ** attempt); continue }
      throw new ProviderError(provider, 'network', reason)
    }
    const text = await res.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { json = null }
    if (res.ok) {
      if (json === null && text) throw new ProviderError(provider, res.status, 'the answer is not JSON')
      return json
    }
    if ((RETRY_STATUS.has(res.status) || retryable(res.status, json)) && attempt < retries) {
      const wait = waitFor(res, attempt)
      if (Date.now() + wait < deadline) { await sleep(wait); continue }
    }
    throw new ProviderError(provider, res.status, messageOf(json, text))
  }
}

/** The connection's access token, or an error that says what is missing. */
export function accessToken (connection, provider) {
  if (!connection || typeof connection.access_token !== 'string' || !connection.access_token) {
    throw new Error(`no ${provider} connection: connect the account in the Cube's settings`)
  }
  const exp = connection.expires_at
  const at = typeof exp === 'number' ? (exp < 1e12 ? exp * 1000 : exp) : (typeof exp === 'string' ? Date.parse(exp) : NaN)
  if (Number.isFinite(at) && at <= Date.now()) throw new Error(`the ${provider} token has expired: connect the account again`)
  return connection.access_token
}
