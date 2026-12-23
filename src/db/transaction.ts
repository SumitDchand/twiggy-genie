// Minimal structural subset of pg so cleanup can be exercised without a server.
export interface Query {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string, values?: unknown[]
  ): Promise<{rows:T[], rowCount:number|null, command?:string}>
}
export interface Client extends Query { release(discard?: boolean): void }
export interface Connections { connect(): Promise<Client> }
export interface Database extends Connections, Query {}

export async function inTransaction<T>(pool: Connections, work: (client: Query) => Promise<T>) {
  const client = await pool.connect()
  let discard = true
  try {
    await client.query('BEGIN')
    let result: T
    try {
      result = await work(client)
    } catch (error) {
      try {
        await client.query('ROLLBACK')
        discard = false
      } catch {
        // Discard the connection, preserving the original operation failure.
      }
      throw error
    }
    // An uncertain commit must never be replayed.
    const resultTag = await client.query('COMMIT')
    // If a callback swallowed a statement error, pg can report ROLLBACK here.
    if (resultTag.command !== undefined && resultTag.command !== 'COMMIT') {
      throw new Error('Transaction did not commit')
    }
    discard = false
    return result
  } finally {
    client.release(discard)
  }
}
