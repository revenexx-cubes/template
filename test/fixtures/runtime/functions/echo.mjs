// Returns what it was called with, so the tests can see the arguments.
export default async function fetch ({ dataset, cursor, connection, settings, ...rest }) {
  return {
    rows: [{ dataset, cursor, provider: connection?.provider ?? null, account_id: settings.account_id ?? null, extra: Object.keys(rest).join(',') }],
    cursor: 'next',
  }
}
