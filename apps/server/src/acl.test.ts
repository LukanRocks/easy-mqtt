import { afterAll, describe, expect, it, vi } from 'vitest'
import { app, configureApp } from './app.js'
import { SESSION_COOKIE, sealSession } from './session.js'
import { DynsecError, type DynsecClient } from '@easy-mqtt/dynsec'

const sessionSecret = 'test-session-secret-for-local-unit-tests'
const pool = configureApp({
  sessionSecret,
  mqttHost: 'localhost',
  mqttPort: 1883,
  port: 3001,
  sessionTtlSeconds: 3600,
  connectionIdleMs: 60000,
  maxConnections: 32,
  commandTimeoutMs: 1000,
  webDir: null,
  cookieSecure: false,
})
const broker = {
  listClients: vi.fn(),
  setClientPassword: vi.fn(),
  getDefaultAclAccess: vi.fn(),
  getClient: vi.fn(),
  modifyClient: vi.fn(),
  createClient: vi.fn(),
  disableClient: vi.fn(),
  enableClient: vi.fn(),
  editRoleAcl: vi.fn(),
  setDefaultAclAccess: vi.fn(),
  addGroupClient: vi.fn(),
}
vi.spyOn(pool, 'getClient').mockResolvedValue(broker as unknown as DynsecClient)
afterAll(() => pool.dispose())

async function request(path: string, body: unknown, method = 'PUT') {
  const session = await sealSession({ username: 'admin', password: 'test', iat: Math.floor(Date.now() / 1000) }, sessionSecret)
  return app.request('/api/' + path, { method, headers: { cookie: SESSION_COOKIE + '=' + session, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

describe('administration routes', () => {
  it('requires authentication for ACL changes', async () => {
    for (const path of ['roles/test/acls', 'default-acl']) {
      expect((await app.request('/api/' + path, { method: 'PUT' })).status).toBe(401)
    }
  })
  it('adds an existing client to a group', async () => {
    expect((await request('groups/ops/clients', { username: 'meter' }, 'POST')).status).toBe(200)
    expect(broker.addGroupClient).toHaveBeenCalledWith('ops', 'meter', -1)
  })
  it('forwards a topic-free change without changing other defaults', async () => {
    const acls = [{ acltype: 'subscribe', allow: false }]
    const original = [{ acltype: 'subscribe', allow: true }]
    broker.getDefaultAclAccess.mockResolvedValueOnce(original).mockResolvedValueOnce(acls)
    expect((await request('default-acl', { acls, original })).status).toBe(200)
    expect(broker.setDefaultAclAccess).toHaveBeenCalledWith(acls)
  })
  it('rejects empty, duplicate and role-only defaults', async () => {
    const entry = { acltype: 'subscribe', allow: true }
    for (const acls of [[], [entry, entry], [{ ...entry, acltype: 'subscribePattern' }]]) {
      expect((await request('default-acl', { acls, original: [entry] })).status).toBe(400)
    }
  })
  it('forwards both ACL versions and rejects malformed replacements', async () => {
    const original = { acltype: 'subscribePattern', topic: 'a/#', priority: 0, allow: false }
    const replacement = { ...original, topic: 'b/#', allow: true }
    expect((await request('roles/test/acls', { original, replacement })).status).toBe(200)
    expect(broker.editRoleAcl).toHaveBeenCalledWith('test', original, replacement)
    for (const change of [{ topic: '' }, { priority: 1.2 }, { acltype: 'subscribe' }]) {
      expect((await request('roles/test/acls', { original, replacement: { ...replacement, ...change } })).status).toBe(400)
    }
    expect(broker.editRoleAcl).toHaveBeenCalledTimes(1)
  })
})

it('rejects stale default ACLs before sending changes', async () => {
  const acls = [{ acltype: 'subscribe', allow: true }]
  broker.getDefaultAclAccess.mockResolvedValueOnce(acls)
  expect((await request('default-acl', { acls, original: [{ acltype: 'subscribe', allow: false }] })).status).toBe(409)
})
it('serializes competing writes from independent requests and rejects stale data', async () => {
  let textdescription = 'old'
  broker.getClient.mockImplementation(async () => ({ username: 'a', textdescription }))
  broker.modifyClient.mockImplementation(async (patch) => {
    await new Promise((r) => setTimeout(r, 20))
    textdescription = patch.textdescription
  })
  const results = await Promise.all(['one', 'two'].map((name) => request('clients/a', { original: { textdescription: 'old' }, textdescription: name })))
  expect(results.map((r) => r.status).sort()).toEqual([200, 409])
  expect(broker.modifyClient).toHaveBeenCalledTimes(1)
})
it('reports a conflict when the broker does not persist the change', async () => {
  broker.getClient.mockResolvedValue({ username: 'a', textdescription: 'old' })
  broker.modifyClient.mockResolvedValue(undefined)
  expect((await request('clients/a', { textdescription: 'new', original: { textdescription: 'old' } })).status).toBe(409)
})

it('checks collection snapshots, including omitted priorities, before replacing roles', async () => {
  const original = { roles: [{ rolename: 'first', priority: -1 }] }
  const roles = [{ rolename: 'second', priority: 10 }]
  broker.getClient.mockResolvedValueOnce({ roles: [{ rolename: 'first' }] }).mockResolvedValue({ roles })
  expect((await request('clients/a', { original, roles })).status).toBe(200)
  expect((await request('clients/a', { original, roles: [] })).status).toBe(409)
  expect((await request('clients/a', { roles: [] })).status).toBe(409)
})

it('requires a valid session and current broker access for audit history', async () => {
  expect((await app.request('/api/admin/audit')).status).toBe(401)
  broker.listClients.mockRejectedValueOnce(new DynsecError('Permission denied'))
  expect((await request('admin/audit', undefined, 'GET')).status).toBe(400)
})
it('records the administrator, outcome and target without writing credentials', async () => {
  const secret = crypto.randomUUID()
  expect((await request('clients/meter/password', { password: secret }, 'POST')).status).toBe(200)
  const response = await request('admin/audit', undefined, 'GET')
  expect(response.status).toBe(200)
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const text = await response.text()
  expect(text).not.toContain(secret)
  expect(text).not.toContain(SESSION_COOKIE)
  expect(JSON.parse(text).events[0]).toMatchObject({ actor: 'admin', target: 'meter', action: 'Change password', status: 200 })
})
it('records conflicts and the submitted ACL values', async () => {
  const original = [{ acltype: 'subscribe', allow: true }]
  const acls = [{ acltype: 'subscribe', allow: false }]
  broker.getDefaultAclAccess.mockResolvedValueOnce(acls)
  expect((await request('default-acl', { acls, original })).status).toBe(409)
  const log = await request('admin/audit', undefined, 'GET')
  expect(JSON.parse(await log.text()).events[0]).toMatchObject({ action: 'Update default ACLs', status: 409, before: JSON.stringify(original), after: JSON.stringify(acls) })
})

it('confirms disabled status before assigning credentials on create', async () => {
  const password = crypto.randomUUID()
  broker.getClient.mockResolvedValueOnce({ disabled: true })
  expect((await request('clients', { username: 'off', disabled: true, password }, 'POST')).status).toBe(201)
  expect(broker.createClient.mock.lastCall?.[0].password).not.toBe(password)
  expect(broker.disableClient).toHaveBeenCalledWith('off')
  expect(broker.setClientPassword).toHaveBeenCalledWith('off', password)
})
it('uses explicit disable and expires the pool even when verification fails', async () => {
  const invalidate = vi.spyOn(pool, 'invalidate')
  broker.getClient.mockResolvedValueOnce({ disabled: false }).mockResolvedValueOnce({ disabled: false })
  expect((await request('clients/meter', { original: { disabled: false }, disabled: true })).status).toBe(409)
  expect(broker.disableClient).toHaveBeenCalledWith('meter')
  expect(invalidate).toHaveBeenCalledWith('meter')
  invalidate.mockRestore()
})
