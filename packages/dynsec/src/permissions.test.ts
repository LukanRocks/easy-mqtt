import { describe, it, expect } from 'vitest'
import { evaluatePermissions, permissionQuerySchema, type PermissionQuery } from './permissions.js'
import { DEFAULT_ACL_TYPES, type Acl, type Role, type Client, type Group } from './schemas.js'
const q: PermissionQuery = { username: 'meter', topic: 'sensors/meter', version: '2.1', operation: 'all' }
const ref = (rolename: string, priority = 0) => ({ rolename, priority })
const acl = (topic: string, allow = true, priority = 0, acltype: Acl['acltype'] = 'publishClientSend') => ({ topic, allow, priority, acltype })
const defaults = DEFAULT_ACL_TYPES.map((acltype) => ({ acltype, allow: acltype === 'publishClientReceive' }))
const run = (acls: Acl[], query: Partial<PermissionQuery> = {}, client: Client = { username: 'meter', roles: [ref('main')] }) =>
  evaluatePermissions({ ...q, ...query }, { client, roles: [{ rolename: 'main', acls }], groups: [], defaults })

describe('Dynamic Security decisions', () => {
  it('applies the highest priority and preserves broker order on ties', () => {
    expect(run([acl('#'), acl('sensors/+', false, 2), acl('sensors/#', true, 2)])[0]?.allow).toBe(false)
  })
  it('checks direct roles before groups and group priority before role priority', () => {
    const groups: Group[] = [
      { groupname: 'low', roles: [ref('allow', 100)] },
      { groupname: 'high', roles: [ref('deny', 0)] },
    ]
    const client: Client = {
      username: 'meter',
      groups: [
        { groupname: 'low', priority: 0 },
        { groupname: 'high', priority: 2 },
      ],
    }
    const roles: Role[] = [
      { rolename: 'deny', acls: [acl('#', false)] },
      { rolename: 'allow', acls: [acl('#')] },
    ]
    const check = () => evaluatePermissions(q, { client, groups, roles, defaults })[0]
    expect(check()?.source?.group?.groupname).toBe('high')
    client.roles = [ref('allow', -1)]
    expect(check()?.allow).toBe(true)
    client.roles = [ref('allow', 1), ref('deny', 2)]
    expect(check()?.allow).toBe(false)
    client.roles = [ref('deny'), ref('allow')]
    expect(check()?.allow).toBe(true)
  })
  it('checks exact literal filters before higher priority patterns', () => {
    const decisions = run([acl('sensors/#', true, 10, 'subscribePattern'), acl('sensors/+', false, 0, 'subscribeLiteral'), acl('sensors/+', true, 2, 'unsubscribePattern')], {
      topic: 'sensors/+',
    })
    expect(decisions.map((d) => d.allow)).toEqual([null, null, false, true])
    expect(run([acl('sensors/+', true, 0, 'subscribePattern')], { topic: 'sensors/#' })[2]?.allow).toBe(false)
  })
  it('uses defaults, protects control topics and excludes dollar topics from #', () => {
    expect(run([]).map((d) => d.allow)).toEqual([false, true, false, false])
    expect(run([acl('#')], { topic: '$SYS/load' })[0]?.allow).toBe(false)
    expect(run([], { topic: '$CONTROL/x' })[1]?.allow).toBe(false)
    expect(run([acl('$CONTROL/#')], { topic: '$CONTROL/x' })[0]?.allow).toBe(true)
  })
  it('distinguishes broker versions and unresolved IDs', () => {
    expect(run([acl('sensors/%u')])[0]?.allow).toBe(true)
    expect(run([acl('sensors/%u')], { version: '2.0' })[0]?.allow).toBe(false)
    expect(run([acl('sensors/%c')])[0]?.allow).toBeNull()
    expect(run([acl('sensors/%c')], { clientid: 'meter' })[0]?.allow).toBe(true)
    expect(run([acl('sensors/%u', true, 0, 'subscribeLiteral')])[2]?.allow).toBe(false)
  })
  it('does not silently fall back for missing assignments or disabled clients', () => {
    expect(run([], {}, { username: 'meter', roles: [ref('missing')] })[1]?.allow).toBeNull()
    expect(run([], {}, { username: 'meter', disabled: true })[1]?.allow).toBe(false)
  })
  it('rejects invalid filters and publish wildcards', () => {
    for (const topic of ['', 'bad#', '+/a/#/b', 'a/+b']) expect(permissionQuerySchema.safeParse({ ...q, topic }).success).toBe(false)
    expect(permissionQuerySchema.safeParse({ ...q, operation: 'publishClientSend', topic: '#' }).success).toBe(false)
  })
})

it('keeps the complete shared filter and protects broker system topics', () => {
  expect(run([acl('$share/ops/#', true, 1, 'subscribePattern')], { topic: '$share/ops/data' })[2]?.allow).toBe(true)
  expect(run([acl('$SYS/#')], { topic: '$SYS/load' })[0]?.allow).toBe(false)
})
it('treats omitted role priority as -1 on the wire', () => {
  const roles = [{ rolename: 'a' }, ref('b', 0)] as Client['roles']
  const snapshot = {
    client: { username: q.username, roles },
    roles: [
      { rolename: 'a', acls: [acl('#')] },
      { rolename: 'b', acls: [acl('#', false)] },
    ],
    groups: [],
    defaults,
  }
  expect(evaluatePermissions(q, snapshot)[0]?.allow).toBe(false)
})
