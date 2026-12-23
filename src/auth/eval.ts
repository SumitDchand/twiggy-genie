import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { estimatedAddress } from './delivery.ts'
import { normalizeProfileInput, PROFILE_FIELDS, type ProfileResult } from '../domain/profile.ts'
import type { AuthResolver, Clock, CommerceReads, UserContext } from '../domain/types.ts'

export interface EvalSession {
  userId: string
  digest: string
  expiresAt: Date
}

export interface EvalStore {
  // Both rows must commit together or neither may exist.
  create(user: UserContext, session: EvalSession): Promise<void>
  lookup(digest: string, now: Date): Promise<{profile: UserContext, expiresAt: Date} | null>
  revoke(digest: string): Promise<void>
}

const digest = (token: string) => createHash('sha256').update(token).digest('hex')
const fresh = () => ({userId: randomUUID(), token: randomBytes(32).toString('base64url')})
const reply = (status: number, body: object) =>
  Response.json(body, {status, headers: {'Cache-Control': 'no-store'}})

// Ignore only identified inert metadata. Unknown fields might carry a restriction.
const extraKeys = ['userId', 'user_id', 'address', 'metadata', 'name', 'id']
const maxBytes = 16 * 1024

const invalid = (reason: string, field = 'body'): ProfileResult => ({ok:false,error:{field,reason}})

async function readProfile(request: Request): Promise<ProfileResult> {
  const reader = request.body?.getReader()
  if (!reader) return invalid('EMPTY')
  const bytes = new Uint8Array(maxBytes)
  let size = 0
  while (true) {
    const {done, value} = await reader.read()
    if (done) break
    if (size + value.length > maxBytes) {
      await reader.cancel()
      return invalid('TOO_LARGE')
    }
    bytes.set(value, size)
    size += value.length
  }
  const raw = new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(0, size))
  const body: unknown = JSON.parse(raw)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalid('NOT_OBJECT')

  // A second "allergens" can hide the first even when escaped. JSON.parse validates
  // syntax first. Count top-level member separators outside quoted strings.
  let depth = 0
  let fields = 0
  for (const [part] of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:]/g)) {
    if (part === '{' || part === '[') depth++
    if (part === '}' || part === ']') depth--
    if (part === ':' && depth === 1) fields++
  }
  if (fields !== Object.keys(body).length) return invalid('DUPLICATE_FIELD')
  const result = normalizeProfileInput(body, {strict:true, extraKeys})
  if (!result.ok) return result
  const {city, unrecognizedAllergens} = result.value
  if ([city,...unrecognizedAllergens].some(x => x.includes('\0') || /[\uD800-\uDFFF]/u.test(x))) return invalid('INVALID_TEXT')
  return result
}

export function createEvalAuth(
  store: EvalStore, catalog: Pick<CommerceReads,'listRestaurants'>, clock: Clock,
  identity: () => {userId: string, token: string} = fresh,
) {
  const resolveBearer: AuthResolver['resolveBearer'] = async token => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null
    const found = await store.lookup(digest(token), clock.now())
    // A queued lookup can cross the expiry boundary after the initial filter.
    return found && found.expiresAt > clock.now() ? found.profile : null
  }

  async function post(request: Request) {
    const result = await readProfile(request).catch(() => invalid('INVALID_JSON'))
    if (!result.ok) {
      const {field,reason} = result.error
      // Arbitrary field names can contain private data. Only echo known names.
      return reply(400, {error:'INVALID_PROFILE',field:PROFILE_FIELDS.includes(field) ? field : 'body',reason})
    }
    const {served, city, ...preferences} = result.value
    try {
      const address = served ? await estimatedAddress(catalog,city) : null
      const {userId, token} = identity()
      const expiresAt = new Date(clock.now().getTime() + 86_400_000)
      await store.create({userId, ...preferences, city, address, profileVersion:1},
        {userId, digest:digest(token), expiresAt})
      return reply(200, {token})
    } catch {
      return reply(503, {error:'SERVICE_UNAVAILABLE'})
    }
  }
  return {post, resolveBearer, revoke: (token: string) => store.revoke(digest(token))}
}
