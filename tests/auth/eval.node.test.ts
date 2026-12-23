import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { offline } from '../integration/offline.ts'
import { DIETS } from '../../src/domain/types.ts'

const base = {diet:'veg', allergens:['peanut'], city:'Bengaluru', budget:500}
const examples = JSON.parse(readFileSync(new URL('../../src/domain/examples/slice1.json', import.meta.url), 'utf8'))
const cases = examples.domain_examples.token_route_normalisation.cases
test('TK-1 through TK-16 through the HTTP handler, with no writes on invalid profiles', async () => {
  const {issue, auth, profiles, sessions} = offline()
  assert.equal(cases.length, 17)
  let created = 0
  for (const {id, body, expect} of cases.slice(0, 16)) {
    const response = await issue(body)
    assert.equal(response.status, expect.status, id)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const result = await response.json()
    if (response.ok) {
      assert.deepEqual(Object.keys(result), ['token'])
      const user = await auth.resolveBearer(result.token)
      assert.ok(user)
      const actual = {...user, address_source:user.address?.source}
      for (const [key,value] of Object.entries(expect.profile)) {
        assert.deepEqual(actual[key as keyof typeof actual], value, id + ' ' + key)
      }
      created++
    } else assert.equal('token' in result, false)
    assert.equal(profiles.size, created)
    assert.equal(sessions.size, created)
  }
})

test('TK-17, four diets, identity overrides ignored and token stored only as a digest', async () => {
  const {issue, auth, sessions, profiles} = offline()
  for (const diet of DIETS) {
    const body = {...base, diet, userId:'override', address:'other', metadata:'ignored'}
    const [a,b] = await Promise.all([issue(body),issue(body)])
    const {token} = await a.json()
    const other = (await b.json()).token
    assert.notEqual(token, other)
    assert.equal(Buffer.from(token,'base64url').length,32)
    const user = await auth.resolveBearer(token)
    assert.ok(user)
    assert.notEqual(user.userId, 'override')
    assert.notEqual(user.userId, (await auth.resolveBearer(other))?.userId)
    assert.equal(user.diet, diet)
    assert.equal(user.address?.label,'Bengaluru city centre (estimated)')
    assert.equal(user.address?.source,'city_centroid')
    assert.equal(user.profileVersion,1)
    assert.equal(sessions.get(createHash('sha256').update(token).digest('hex'))?.userId, user.userId)
    assert.ok(!JSON.stringify([...sessions, ...profiles]).includes(token))
  }
  assert.equal(profiles.size,8)
})

test('fresh profile per lookup, exact expiration boundary, revocation, invalid tokens', async () => {
  const {issue, auth, profiles, time} = offline()
  const {token} = await (await issue(base)).json()
  const user = await auth.resolveBearer(token)
  assert.ok(user)
  profiles.set(user.userId,{...user, budget:0, profileVersion:2})
  time.ms += 86_400_000 - 1
  assert.equal((await auth.resolveBearer(token))?.budget,0)
  time.ms++
  for (const bad of [token, '', 'x', token+' ', 'Bearer '+token]) assert.equal(await auth.resolveBearer(bad),null)
  const b = (await (await issue(base)).json()).token
  await auth.revoke(b)
  assert.equal(await auth.resolveBearer(b),null)
})

test('malformed JSON, duplicate keys and hidden restriction fields fail without writes', async () => {
  const {auth, issue, sessions, profiles} = offline()
  for (const body of ['{', 'null', '[]', '{"allerg\\u0065ns":["sesame"],'+JSON.stringify(base).slice(1)]) {
    const r = await auth.post(new Request('http://localhost/', {method:'POST', body}))
    assert.equal(r.status,400)
  }
  for (const key of ['foodAllergies','extra_restrictions','allergies','Allergens','dietaryRestrictions']) {
    assert.equal((await issue({...base,[key]:['sesame']})).status,400)
  }
  assert.equal(sessions.size+profiles.size,0)
})

test('catalog and storage failures return a redacted 503', async () => {
  const {issue, repo, store, sessions} = offline()
  store.create = async () => { throw Error('private database diagnostic') }
  for (const broken of [false,true]) {
    if (broken) repo.listRestaurants = async () => []
    const result = await issue(base)
    assert.equal(result.status,503)
    assert.doesNotMatch(await result.text(),/private|test-1|token/i)
  }
  assert.equal(sessions.size,0)
})

test('size and text limits preserve valid Unicode and reject invalid storage inputs', async () => {
  const {issue, profiles} = offline()
  for (const city of ['\0','\ud800','x'.repeat(16384)]) assert.equal((await issue({...base,city})).status,400)
  assert.equal((await issue({...base,city:'🌇',metadata:{note:'"a": [{}]'}})).status,200)
  assert.equal(profiles.size,1)
})

test('K1 fixed field hints without reflecting submitted keys or values', async () => {
  const {issue, profiles} = offline()
  for (const [patch, field, reason] of [
    [{budget:1.5}, 'budget','INVALID'],
    [{diet:'private'},'diet','INVALID'],
    [{allergens:[null]},'allergens','INVALID'],
    [{'privateAllergies':['private']},'body','UNSUPPORTED_RESTRICTION_FIELD'],
    [{'private-note':'private'},'body','UNKNOWN_FIELD'],
  ] as const) {
    const response = await issue({...base,...patch})
    assert.equal(response.status,400)
    assert.deepEqual(await response.json(),{error:'INVALID_PROFILE',field,reason})
  }
  assert.equal(profiles.size,0)
})

test('a token expiring during the store lookup cannot resolve after the deadline', async () => {
  const {auth,issue,time,store} = offline()
  const {token} = await (await issue(base)).json()
  time.ms += 86_399_999
  const lookup = store.lookup
  store.lookup = async (...args)=>{
    const found = await lookup(...args)
    time.ms++
    return found
  }
  assert.equal(await auth.resolveBearer(token),null)
})

test('K2 duplicated restaurant IDs and invalid coordinates do not produce a centroid or a session', async () => {
  const {repo,issue,sessions} = offline()
  const rows = await repo.listRestaurants({city:base.city})
  for (const patch of [{id:rows[1]!.id},{lat:NaN},{lng:181}]) {
    repo.listRestaurants = async () => [{...rows[0]!,...patch},...rows.slice(1)]
    assert.equal((await issue(base)).status,503)
  }
  assert.equal(sessions.size,0)
})
