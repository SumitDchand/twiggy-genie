// Account-change notice between same-origin tabs (Claude, R21). The account page announces; the Genie page
// listens (genie/page.tsx → sessionGuard().change()) and drops any request that started before the change.
// Only a server-confirmed sign-in, sign-up or sign-out is announced as {type:'changed'}. A server-confirmed in-app
// profile save is announced as {type:'profile'} (R25), so other tabs drop results computed for the old profile.
// Neither notice carries profile, health or account data. A failure, an unreadable reply or a network error is
// not a confirmed change; the receiving page still detects those cases itself (401/409 on its next request).
export const SESSION_CHANNEL = 'twiggy-genie-session'

/** True only for the success replies of src/auth/accounts.ts: login 200, signup 201 (profile view), logout 200 {signedOut}. */
export function isAccountChange(action:unknown, status:number, data:unknown):boolean {
  if (typeof data !== 'object' || data === null || Array.isArray(data) || 'error' in data) return false
  const reply = data as Record<string, unknown>
  const view = typeof reply.editKey === 'string' && typeof reply.profile === 'object' && reply.profile !== null
  if (action === 'logout') return status === 200 && reply.signedOut === true
  if (action === 'login') return status === 200 && view
  if (action === 'signup') return status === 201 && view
  return false
}

/** True only for the success reply of an in-app profile save: update 200 with the profile view. */
export function isProfileSaved(action:unknown, status:number, data:unknown):boolean {
  if (action !== 'update' || status !== 200 || typeof data !== 'object' || data === null || Array.isArray(data) || 'error' in data) return false
  const reply = data as Record<string, unknown>
  return typeof reply.editKey === 'string' && typeof reply.profile === 'object' && reply.profile !== null
}

export type Notice = 'changed'|'profile'
/** Which notice, if any, a confirmed account reply warrants. */
export const noticeFor = (action:unknown, status:number, data:unknown):Notice|null =>
  isAccountChange(action, status, data) ? 'changed' : isProfileSaved(action, status, data) ? 'profile' : null
/** Receiver side: only an exact {type:'profile'} is a profile save; anything else is treated as an account change. */
export function noticeKind(data:unknown):Notice {
  return typeof data === 'object' && data !== null && !Array.isArray(data) && Object.keys(data).length === 1 &&
    (data as Record<string, unknown>).type === 'profile' ? 'profile' : 'changed'
}

type Channel = {postMessage(message:unknown):void, close():void}
/** Tell other tabs. Never throws: an unsupported browser simply gets no notice. Returns whether it was posted. */
export function announceAccountChange(open:(name:string)=>Channel = name => new BroadcastChannel(name), type:Notice = 'changed'):boolean {
  try {
    const channel = open(SESSION_CHANNEL)
    try { channel.postMessage({type}) } finally { channel.close() }
    return true
  } catch {
    return false
  }
}
