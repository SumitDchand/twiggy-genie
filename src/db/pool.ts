import { Pool } from 'pg'

export function openPool(url: string | undefined, schema = 'public') {
  if (!url || !/^(public|tg_test_[a-f0-9]{32})$/.test(schema)) throw new Error('Missing database URL or invalid schema')
  const pool = new Pool({
    connectionString:url, max:8, connectionTimeoutMillis:5000, statement_timeout:10000,
    options:'-c search_path=' + schema,
  })
  pool.on('error', () => console.error('Idle database connection failed'))
  return pool
}
