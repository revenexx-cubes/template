// Lists what the connection reaches; echoes the provider so the test sees
// the connection arrived. Never returns the token.
export default async function options ({ connection, settings }) {
  if (connection?.access_token === 'fail') {
    const err = new Error(`provider refused token ${connection.access_token}`)
    err.name = 'ProviderError'
    throw err
  }
  return [
    { value: '1', label: `Account one (${connection?.provider ?? 'none'})` },
    { value: '2', label: 'Account two', description: settings?.region ?? '' },
  ]
}
