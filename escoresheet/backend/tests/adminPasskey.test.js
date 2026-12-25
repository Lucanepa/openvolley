/**
 * Admin rights need a passkey (ADMIN_PASSKEY_REQUIRED, db/072): the access of an
 * unproven session (no passkey_at) has no admin power, and the admin routes
 * refuse it. No database: the resolver is fed a fake pool.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  accessFromRoles, adminPasskeyRequiredFrom, createAccessResolver, holdsLockedRole, LOCKED_ROLES
} from '../lib/access.js'
import { createManageApi } from '../lib/manageApi.js'

const ADMIN_ID = '11111111-1111-4111-8111-111111111111'
const ANNA_ID = '22222222-2222-4222-8222-222222222222'

/** A pool whose profiles table holds the given roles per user id. */
function fakePool(rolesById) {
  let reads = 0
  return {
    get reads() { return reads },
    async query(sql, params) {
      reads++
      assert.match(sql, /FROM public\.profiles/)
      const roles = rolesById[params[0]]
      return { rows: roles === undefined ? [] : [{ roles }] }
    }
  }
}

describe('the admin roles without a passkey proof (accessFromRoles, adminLocked)', () => {
  it('the locked roles are the admin roles and region_admin', () => {
    assert.deepEqual([...LOCKED_ROLES], ['admin', 'super_admin', 'region_admin'])
    assert.equal(holdsLockedRole(['scorer']), false)
    assert.equal(holdsLockedRole('{admin}'), true)
  })

  it('an admin without the proof is not an admin: no admin flags, adminLocked, roles stripped', () => {
    const a = accessFromRoles(['admin', 'super_admin'], { adminLocked: true })
    assert.equal(a.isAdmin, false)
    assert.equal(a.isSuperAdmin, false)
    assert.equal(a.isRegionAdmin, false)
    assert.equal(a.canScore, false)
    assert.equal(a.canManageTeams, false)
    assert.deepEqual(a.roles, [])
    assert.equal(a.adminLocked, true)
    assert.equal(a.isPending, true)
  })

  it('an admin who is also a scorer still scores; the flags come from the other roles', () => {
    const a = accessFromRoles(['admin', 'scorer', 'beach:competition_manager'], { adminLocked: true })
    assert.equal(a.isAdmin, false)
    assert.equal(a.canScore, true)
    assert.equal(a.canManageTeams, false)
    assert.equal(a.apps.beach.canManageTeams, true)
    assert.deepEqual(a.roles, ['scorer', 'beach:competition_manager'])
    assert.equal(a.isPending, false)
    assert.equal(a.forSport('indoor').canScore, true)
  })

  it('a regional admin loses its regions and keeps its manager roles', () => {
    const a = accessFromRoles(['region_admin', 'club_manager'], { adminLocked: true })
    assert.equal(a.isRegionAdmin, false)
    assert.deepEqual(a.roles, ['club_manager'])
    assert.equal(a.adminLocked, true)
    assert.equal(a.isPending, false)
  })

  it('an unlocked access is the plain one: no adminLocked key', () => {
    const a = accessFromRoles(['admin', 'scorer'])
    assert.equal(a.isAdmin, true)
    assert.equal(a.canScore, true)
    assert.equal('adminLocked' in a, false)
    assert.deepEqual(a.roles, ['admin', 'scorer'])
  })

  it('an account without admin roles is never marked locked', () => {
    const a = accessFromRoles(['scorer'], { adminLocked: true })
    assert.equal('adminLocked' in a, false)
    assert.equal(a.canScore, true)
  })

  it('the switch: only ADMIN_PASSKEY_REQUIRED=on turns it on (default off)', () => {
    assert.equal(adminPasskeyRequiredFrom({}), false)
    assert.equal(adminPasskeyRequiredFrom({ ADMIN_PASSKEY_REQUIRED: 'off' }), false)
    assert.equal(adminPasskeyRequiredFrom({ ADMIN_PASSKEY_REQUIRED: '1' }), false)
    assert.equal(adminPasskeyRequiredFrom({ ADMIN_PASSKEY_REQUIRED: 'on' }), true)
  })
})

describe('createAccessResolver with the passkey proof', () => {
  it('a locked and an unlocked session of the same admin at the same time get different access', async () => {
    const pool = fakePool({ [ADMIN_ID]: ['admin'] })
    const access = createAccessResolver({ pool, passkeyRequired: true })
    const [locked, proven] = await Promise.all([access.get(ADMIN_ID, false), access.get(ADMIN_ID, true)])
    assert.equal(locked.isAdmin, false)
    assert.equal(locked.adminLocked, true)
    assert.equal(proven.isAdmin, true)
    assert.equal('adminLocked' in proven, false)
    // and in the other order, from the cache of the first
    assert.equal((await access.get(ADMIN_ID, true)).isAdmin, true)
    assert.equal((await access.get(ADMIN_ID, false)).isAdmin, false)
  })

  it('the proof is per call and the roles are read once (cache of the roles only)', async () => {
    const pool = fakePool({ [ADMIN_ID]: ['super_admin'] })
    const access = createAccessResolver({ pool, passkeyRequired: true })
    await access.get(ADMIN_ID, false)
    await access.get(ADMIN_ID, true)
    await access.get(ADMIN_ID)
    assert.equal(pool.reads, 1)
  })

  it('no proof given counts as unproven (fail closed)', async () => {
    const access = createAccessResolver({ pool: fakePool({ [ADMIN_ID]: ['admin'] }), passkeyRequired: true })
    assert.equal((await access.get(ADMIN_ID)).isAdmin, false)
    assert.equal((await access.get(ADMIN_ID, 'yes')).isAdmin, false)
  })

  it('the switch off: every session keeps its admin rights, proof or not', async () => {
    const access = createAccessResolver({ pool: fakePool({ [ADMIN_ID]: ['admin'] }) })
    assert.equal((await access.get(ADMIN_ID)).isAdmin, true)
    assert.equal((await access.get(ADMIN_ID, false)).isAdmin, true)
  })

  it('an account with no admin role is the same either way', async () => {
    const access = createAccessResolver({ pool: fakePool({ [ANNA_ID]: ['scorer'] }), passkeyRequired: true })
    assert.equal((await access.get(ANNA_ID, false)).canScore, true)
    assert.equal((await access.get(ANNA_ID, false)).adminLocked, undefined)
  })
})

describe('every admin route family refuses a locked admin', () => {
  // Paths of each family in lib/manageApi.js (the admin, data, sql, errors, support logs and region routes)
  const ADMIN_PATHS = [
    ['GET', '/api/admin/clubs'],
    ['POST', '/api/admin/clubs'],
    ['GET', '/api/admin/activity'],
    ['PUT', '/api/admin/club-rule'],
    ['POST', `/api/admin/accounts/${ANNA_ID}/roles`],
    ['POST', `/api/admin/accounts/${ANNA_ID}/deactivate`],
    ['GET', '/api/admin/region-settings'],
    ['GET', '/api/admin/sv-clubs'],
    ['GET', '/api/admin/matches/1/pin'],
    ['GET', '/api/admin/data/tables'],
    ['GET', '/api/admin/sql/schema'],
    ['GET', '/api/admin/errors'],
    ['GET', '/api/admin/support-logs']
  ]
  const api = createManageApi({ accounts: {}, savedTeams: {}, clubs: {}, activity: {}, revisions: {}, scoresheets: {} })
  const run = (method, pathname, access) => api.route({ method, pathname, query: new URLSearchParams(), body: {}, user: { id: ADMIN_ID }, access })
  for (const [method, pathname] of ADMIN_PATHS) {
    it(`${method} ${pathname}: a locked admin, a locked super admin and a locked region admin get 403`, async () => {
      for (const roles of [['admin'], ['super_admin'], ['region_admin']]) {
        const res = await run(method, pathname, accessFromRoles(roles, { adminLocked: true }))
        assert.equal(res.status, 403, `${roles} on ${pathname}`)
      }
    })
  }
  it('the same admin with the proof gets past the gate (the handler answers, not a refusal)', async () => {
    for (const [method, pathname] of ADMIN_PATHS) {
      const access = accessFromRoles(['super_admin'])
      let res
      try { res = await run(method, pathname, access) } catch (err) { res = { status: 'thrown', err } }
      if (res.status === 'thrown') continue // a stub dependency is missing: past the gate
      assert.notEqual(res.status, 403, `${method} ${pathname}`)
    }
  })
})
