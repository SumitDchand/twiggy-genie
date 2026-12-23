// Test-only identities. Never exported by the app or accepted by the database.
import { createEvalAuth, type EvalStore, type EvalSession } from '../../src/auth/eval.ts'
import { readCatalog } from '../../src/db/seed.ts'
import { createCommerceService } from '../../src/domain/commerce.ts'
import { makeMemoryRepo } from '../domain/memoryRepo.ts'
import type { UserContext } from '../../src/domain/types.ts'

const {restaurants, dishes} = readCatalog()

export function offline() {
  const repo = makeMemoryRepo({restaurants, dishes, users: []})
  const sessions = new Map<string, EvalSession>()
  const profiles = new Map<string, UserContext>()
  const store: EvalStore = {
    async create(user, session) {
      sessions.set(session.digest, structuredClone(session))
      profiles.set(user.userId, user)
      repo.setProfile(user)
    },
    async lookup(digest, now) {
      const s = sessions.get(digest)
      if (!s || s.expiresAt <= now) return null
      const profile = profiles.get(s.userId)
      return profile ? structuredClone({profile,expiresAt:s.expiresAt}) : null
    },
    async revoke(digest) { sessions.delete(digest) },
  }
  let n = 0
  const time = {ms: Date.UTC(2026, 11, 23)}
  const auth = createEvalAuth(store, repo, {now: () => new Date(time.ms)}, () => ({
    userId: 'test-' + ++n, token: Buffer.from(String(n).padStart(32,'0')).toString('base64url'),
  }))
  const issue = (body: unknown) => auth.post(new Request('http://localhost/api/eval/token', {
    method: 'POST', body: JSON.stringify(body), headers: {'Content-Type': 'application/json'},
  }))
  return {repo, sessions, profiles, auth, time, issue, store, service: createCommerceService(repo)}
}
