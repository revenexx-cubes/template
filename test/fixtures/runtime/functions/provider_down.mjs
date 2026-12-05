import { ProviderError } from '../../../../lib/http.mjs'

export default async function fetch () {
  throw new ProviderError('example', 503, 'Service unavailable')
}
