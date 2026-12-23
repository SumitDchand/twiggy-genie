// MCP endpoint (Claude-owned). Stateless Streamable HTTP: gate → bearer → fresh SDK server per request.
// Logic lives in src/mcp/sdkServer.ts (tested offline); this file only wires Codex's runtime services.
// S1 only by default. TWIGGY_CHECKOUT=on (src/server/features.ts) serves all eight tools on the checkout store.
import { checkoutRuntime, runtime as services } from '../../src/server/runtime.ts'
import { createMcpRoute } from '../../src/mcp/sdkServer.ts'
import { checkoutEnabled } from '../../src/server/features.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const checkout = checkoutEnabled(process.env)
const handle = checkout ? createMcpRoute(checkoutRuntime, { checkout: true }) : createMcpRoute(services) // S1 only by default
export const POST = handle
// The gate answers GET/DELETE with 405 (no sessions or server streams).
export const GET = handle
export const DELETE = handle
