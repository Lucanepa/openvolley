/**
 * Access the way the app gives it since invite codes were removed (19.12.2026):
 * a sign-up asks for roles (`requests`, the sign-up form's parts), and an admin
 * approves them through POST /api/admin/accounts/:id/requests. Tests only; the
 * server and the approval route are the real ones.
 */
import { randomBytes } from 'node:crypto'
import { api, sleep } from './e2eServer.js'

let ipSeq = 0
const freshIp = () => `198.18.${Math.floor(ipSeq / 250) % 250}.${(ipSeq++ % 250) + 1}`

/** A new signed-in account whose sign-up asked for `requests` (granted nothing yet). */
export async function signUpWithRequests (base, { name, requests = [], app } = {}) {
  const email = `${name}-${randomBytes(3).toString('hex')}@example.ch`
  const password = 'correct-horse-battery'
  const ip = freshIp()
  const up = await api(base, '/api/auth/sign-up', {
    headers: { 'cf-connecting-ip': ip },
    body: { email, password, metadata: { first_name: name, last_name: 'Test' }, ...(app ? { app } : {}), ...(requests.length ? { requests } : {}) }
  })
  if (up.status !== 200) throw new Error(`sign-up ${name}: ${up.status} ${up.text}`)
  let inn
  for (let attempt = 0; attempt < 10; attempt++) {
    inn = await api(base, '/api/auth/sign-in', { headers: { 'cf-connecting-ip': ip }, body: { email, password } })
    if (!(inn.status === 503 && inn.json?.error?.code === 'auth_busy')) break
    await sleep(1100)
  }
  if (inn.status !== 200) throw new Error(`sign-in ${name}: ${inn.status} ${inn.text}`)
  return { id: inn.json.data.user.id, token: inn.json.data.session.access_token, email }
}

/** The admin approves every open part of `user`'s requests (the parts of /api/me). */
export async function approveAllRequests (base, admin, user) {
  const me = await api(base, '/api/me', { method: 'GET', token: user.token, proto: null })
  const parts = me.json?.data?.requests || []
  if (!parts.length) return { approved: 0 }
  const r = await api(base, `/api/admin/accounts/${user.id}/requests`, {
    token: admin.token,
    body: { approve: parts.map((p) => (p.team_id ? { id: p.id, team_id: p.team_id } : { id: p.id })) }
  })
  if (r.status !== 200) throw new Error(`approve ${user.email}: ${r.status} ${r.text}`)
  return { approved: parts.length }
}

/** A signed-in account given the roles and clubs of `requests`, approved by the admin. */
export async function accountWithApprovedRequests (base, admin, { name, requests }) {
  const user = await signUpWithRequests(base, { name, requests })
  await approveAllRequests(base, admin, user)
  return user
}

/** A signed-in account asks for `requests` after its sign-up, and the admin approves them. */
export async function askAndApprove (base, admin, user, requests) {
  const r = await api(base, '/api/account/requests', { token: user.token, body: { requests } })
  if (r.status !== 200) throw new Error(`ask ${user.email}: ${r.status} ${r.text}`)
  return approveAllRequests(base, admin, user)
}
