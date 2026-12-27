// R59 regression (found in the loopback browser run): a guest's own non-veg dish in a vegetarian host's group cart
// carries guest_diet: true. The MCP cart schema is closed (additionalProperties false), so without that key the host's
// view_cart, and every chat turn's cart frame, failed with "declined by the ordering service". Real SDK client,
// in-memory repo, synthetic users; nothing is ordered.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client'
import type {Dish, Restaurant, UserContext} from '../../src/domain/types.ts'
import {createCommerceService} from '../../src/domain/commerce.ts'
import {createCheckoutService} from '../../src/domain/checkout.ts'
import {createMcpToolHandler} from '../../src/mcp/registry.ts'
import {handleMcpRequest} from '../../src/mcp/sdkServer.ts'
import {OUTPUT_SCHEMAS} from '../../src/mcp/schemas.ts'
import {makeMemoryRepo} from '../domain/memoryRepo.ts'
import {check} from './schemaLite.ts'

const json = (p:string) => JSON.parse(readFileSync(new URL('../../' + p, import.meta.url), 'utf8'))
const ORIGIN = 'http://127.0.0.1:3000'
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read dynamic tool JSON
type SC = Record<string, any>

test('R59 the host’s cart over MCP with a guest’s own non-veg dish: valid output, marked guest_diet, nothing else changed', async () => {
  const host:UserContext = json('src/domain/examples/slice1.json').fixture_users.u_example // veg, Bengaluru, peanut
  let guests:Record<string, number> = {}
  const repo = makeMemoryRepo({restaurants:json('twiggy_genie_v1/restaurants.json') as Restaurant[], dishes:json('twiggy_genie_v1/dishes.json') as Dish[],
    users:[host], guestPortions:async () => guests})
  const commerce = createCommerceService(repo)
  assert.equal((await commerce.addToCart(host, {dish_id:'D0001', quantity:1, mode:'add'})).ok, true, 'the host’s own veg dish')
  guests = {D0002:1} // a non-veg guest added D0002 through the group link (checked against the guest's own diet)
  assert.equal((await commerce.addToCart(host, {dish_id:'D0002', quantity:1, mode:'add'}, {guestPortion:true})).ok, true)
  const tools = createMcpToolHandler({commerce, checkout:createCheckoutService(repo, {now:() => new Date(Date.UTC(2026, 11, 27, 7))})})
  const auth = {async resolveBearer(t:string) { return t === 'tok-host' ? structuredClone(host) : null }}
  const client = new Client({name:'twiggy-test', version:'0.0.0'})
  await client.connect(new StreamableHTTPClientTransport(new URL(ORIGIN + '/mcp'), {
    fetch:(async (u:string|URL, i?:RequestInit) => handleMcpRequest(new Request(u, i), {allowedOrigins:new Set([ORIGIN]), auth, tools})) as never,
    requestInit:{headers:{authorization:'Bearer tok-host'}}}))
  try {
    const view = await client.callTool({name:'view_cart', arguments:{}}) as SC
    assert.equal(view.isError, false, JSON.stringify(view.content).slice(0, 300))
    const items = view.structuredContent.items as SC[]
    assert.deepEqual(items.map(i => [i.dish_id, i.allowed, i.guest_diet]), [['D0001', true, undefined], ['D0002', true, true]])
    assert.deepEqual(check(OUTPUT_SCHEMAS.view_cart as never, view.structuredContent), [])
    // The waiver covers the guest's portion only: the host adding another one is still blocked by the host's diet.
    const more = await client.callTool({name:'add_to_cart', arguments:{dish_id:'D0002', quantity:1}}) as SC
    assert.equal(more.isError, true)
    assert.equal(more.structuredContent.error.code, 'DIET_CONFLICT')
    // And a key outside the schema is still refused: the cart line stays a closed shape.
    assert.notDeepEqual(check(OUTPUT_SCHEMAS.view_cart as never, {...view.structuredContent, items:[{...items[1], extra:1}]}), [])
  } finally { await client.close() }
})
