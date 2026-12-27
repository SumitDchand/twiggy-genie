// R42 (bonus X3): POST /api/group. Same-origin JSON only, signed-in users only. The link token travels in the
// request body (never in a URL the server logs). Actions: create, close, cancel (host); view, join, add, remove (anyone signed in
// with the link). Ordering itself stays in Genie: there is no place, confirm or cancel action here.
import type {GroupResult, GroupService} from '../domain/group.ts'
import type {UserContext} from '../domain/types.ts'

type Options = {
  origin:string|undefined
  user:(req:Request,site:string)=>Promise<UserContext|null>
  service:GroupService|null
  /** R59: the signed-in person's own open group as host (restaurant and closing time only), for /group without a link. */
  mine?:(me:UserContext)=>Promise<{restaurant:string, expiresAt:string}|null>
}
const ACTIONS = ['create', 'close', 'view', 'join', 'add', 'remove', 'cancel', 'mine'] as const
const STATUS:Record<string,number> = {NOT_FOUND:404, CLOSED:410, EMPTY_CART:409, NAME:422, NOT_ALLOWED:422, LIMIT:409, NOT_YOURS:403, CONFLICT:409, CART:503}

/** R59: a log-safe failure class: the SQLSTATE for a database error, else whether it was a pool or statement timeout. */
export function failureClass(error:unknown) {
  const code = (error as {code?:unknown})?.code
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return 'sqlstate ' + code
  const message = String((error as {message?:unknown})?.message ?? '')
  return /timeout exceeded when trying to connect/.test(message) ? 'pool wait timeout' : /timeout/i.test(message) ? 'timeout' : 'error'
}

export function createGroupRoute({origin, user, service, mine}:Options) {
  const json = (status:number, body:unknown) => Response.json(body, {status, headers:{'cache-control':'no-store'}})
  const unavailable = () => json(503, {error:'UNAVAILABLE', message:'Group orders aren’t available right now.'})
  return async (req:Request) => {
    if (!origin || !service) return unavailable()
    if (req.headers.get('origin') !== origin) return json(403, {error:'FORBIDDEN', message:'Cross-site request refused.'})
    if (!(req.headers.get('content-type') ?? '').startsWith('application/json')) return json(415, {error:'JSON', message:'Send JSON.'})
    let body:Record<string, unknown>
    try {
      const text = await req.text()
      if (text.length > 2000) return json(413, {error:'TOO_LARGE', message:'Request too large.'})
      const parsed:unknown = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error()
      body = parsed as Record<string, unknown>
    } catch { return json(400, {error:'JSON', message:'Malformed request.'}) }
    let me:UserContext|null
    try { me = await user(req, origin) } catch { return unavailable() }
    if (!me) return json(401, {error:'SIGNED_OUT', message:'Log in or sign up to join this group order.'})
    try {
      let result:GroupResult<unknown>
      switch (body.action) {
        // R59: read-only; the link itself can't be rebuilt (only its digest is stored), so this never returns a token.
        case 'mine': { const g = mine ? await mine(me) : null; return json(200, g ? {hosting:true, ...g} : {hosting:false}) }
        case 'create': result = await service.create(me, body.minutes ?? 180, body.name, body.keep ?? 'cart'); break
        case 'close': await service.close(me); return json(200, {closed:true})
        case 'view': result = await service.view(body.token, me); break
        case 'join': result = await service.join(body.token, me, body.name); break
        case 'add': result = await service.add(body.token, me, body.dish_id, body.name); break
        case 'remove': result = await service.remove(body.token, me, body.dish_id); break
        case 'cancel': result = await service.cancel(body.token, me); break
        default: return json(400, {error:'ACTION', message:'Unknown action.'})
      }
      return result.ok ? json(200, result.value) : json(STATUS[result.error] ?? 400, {error:result.error, message:result.message})
    } catch (error) {
      // Includes a database without src/db/groups.sql applied (undefined table): fail closed, change nothing else.
      // R59: say why in the server log (a class only: no ids, tokens or text), so a busy database can be told apart.
      const action = ACTIONS.find(a => a === body.action) ?? 'other'
      console.error('group ' + action + ' failed: ' + failureClass(error))
      return unavailable()
    }
  }
}
