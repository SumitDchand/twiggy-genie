import {createAccountHandler} from '../../../src/auth/accounts.ts'
import {postgresAccounts} from '../../../src/db/accounts.ts'
import {database,runtime as services} from '../../../src/server/runtime.ts'

export const runtime = 'nodejs'
const local = process.env.NODE_ENV === 'development' ? 'http://127.0.0.1:3000' : undefined
const handle = createAccountHandler(postgresAccounts(database),services.repo,services.clock,process.env.APP_ORIGIN || local)
export const GET = handle
export const POST = handle
