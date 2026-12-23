// MCP endpoint (Claude-owned). Stateless Streamable HTTP: gate → bearer → fresh SDK server per request.
// Logic lives in src/mcp/sdkServer.ts (tested offline); this file only wires Codex's runtime services.
// Default createMcpRoute options serve only the four S1 tools until CX-06 S2 clearance.
import { runtime as services } from '../../src/server/runtime.ts'
import { createMcpRoute } from '../../src/mcp/sdkServer.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const handle = createMcpRoute(services) // S1 only (default) until S2 clearance
export const POST = handle
// The gate answers GET/DELETE with 405 (no sessions or server streams).
export const GET = handle
export const DELETE = handle
