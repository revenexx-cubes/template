// Fails with the token and the secret in its message, as a careless function might.
export default async function fetch ({ connection, settings }) {
  throw new Error(`request failed with token ${connection.access_token} and ${settings.api_secret}`)
}
