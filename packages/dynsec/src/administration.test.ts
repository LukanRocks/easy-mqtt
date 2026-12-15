import { expect, it } from 'vitest'
import { roleUsageIndex } from './administration.js'
import { evaluatePermissions } from './permissions.js'

const roles = [{ rolename: 'viewer', priority: 0 }]
const groups = ['north', 'south'].map((groupname) => ({ groupname, roles }))
const memberships = groups.map(({ groupname }) => ({ groupname, priority: 1 }))
it('counts overlapping direct and inherited assignments once per client', () => {
  const index = roleUsageIndex(
    [{ username: 'both', roles, groups: memberships }, { username: 'inherited', groups: memberships }, { username: 'direct', roles }, { username: 'none' }],
    groups,
  )
  expect(index.get('viewer')).toEqual({ groups: ['north', 'south'], direct: ['both', 'direct'], inherited: ['both', 'inherited'], affected: ['both', 'inherited', 'direct'] })
})
it('reports groups with no members', () => {
  expect(roleUsageIndex([], groups).get('viewer')?.groups).toEqual(['north', 'south'])
  expect(roleUsageIndex([], groups).get('viewer')?.affected).toEqual([])
})
it('returns only the roles evaluated through the first decisive rule', () => {
  const decisions = evaluatePermissions(
    { version: '2.1', operation: 'subscribe', username: 'both', topic: 'data' },
    {
      client: { username: 'both', roles: [{ rolename: 'first', priority: -1 }], groups: memberships },
      groups,
      defaults: [],
      roles: [{ rolename: 'first' }, { rolename: 'viewer', acls: [{ topic: 'data', acltype: 'subscribeLiteral', priority: 10, allow: false }] }],
    },
  )
  expect(decisions[0]?.checked?.map((s) => [s.role.rolename, s.group?.groupname])).toEqual([
    ['first', undefined],
    ['viewer', 'north'],
  ])
  expect(decisions[0]?.allow).toBe(false)
})
