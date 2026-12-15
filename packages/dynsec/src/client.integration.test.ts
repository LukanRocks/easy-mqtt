import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import mqtt, { type MqttClient } from 'mqtt'
import { evaluatePermissions } from './permissions.js'
import { DynsecClient } from './client.js'

/**
 * Integration tests ported from the reference Dynsec.Test suite. They require a
 * live Mosquitto with the dynamic-security plugin and an `admin` client.
 *
 * Enable with DYNSEC_IT=1. Configure via env:
 *   MQTT_TEST_HOST (default localhost), MQTT_TEST_PORT (1883),
 *   MQTT_TEST_USER (admin), MQTT_TEST_PASS (password).
 */
const enabled = process.env.DYNSEC_IT === '1'
const host = process.env.MQTT_TEST_HOST ?? 'localhost'
const port = Number(process.env.MQTT_TEST_PORT ?? '1883')
const username = process.env.MQTT_TEST_USER ?? 'admin'
const password = process.env.MQTT_TEST_PASS ?? 'password'

describe.skipIf(!enabled)('DynsecClient (integration)', () => {
  let mqttClient: MqttClient
  let client: DynsecClient

  beforeAll(async () => {
    mqttClient = await mqtt.connectAsync(`mqtt://${host}:${port}`, {
      username,
      password,
      connectTimeout: 5000,
      reconnectPeriod: 0,
    })
    client = new DynsecClient(mqttClient)
  })

  afterAll(async () => {
    client?.dispose()
    await mqttClient?.endAsync()
  })

  it('gets the default ACL access (4 entries)', async () => {
    const acls = await client.getDefaultAclAccess()
    expect(acls).not.toBeNull()
    expect(acls).toHaveLength(4)
  })

  it('gets the anonymous group', async () => {
    await expect(client.getAnonymousGroup()).resolves.toBeDefined()
  })

  it('lists clients', async () => {
    const res = await client.listClients(false)
    expect(res.items).toBeDefined()
    expect(res.items).toContain(username)
  })

  it('lists clients verbose', async () => {
    const res = await client.listClients(true)
    expect(res.items).toBeDefined()
    expect(res.items.some((c) => c.username === username)).toBe(true)
  })

  it('gets a client', async () => {
    const c = await client.getClient(username)
    expect(c.username).toBe(username)
  })

  it('lists groups', async () => {
    await expect(client.listGroups(false)).resolves.toBeDefined()
  })

  it('lists groups verbose', async () => {
    await expect(client.listGroups(true)).resolves.toBeDefined()
  })

  it('lists roles', async () => {
    const res = await client.listRoles(false)
    expect(res.items).toBeDefined()
  })

  it('lists roles verbose', async () => {
    await expect(client.listRoles(true)).resolves.toBeDefined()
  })

  it('performs a full client lifecycle', async () => {
    const name = `test-${Date.now()}`
    await client.createClient({ username: name, password: 'secret', textname: 'Test' })
    try {
      const created = await client.getClient(name)
      expect(created.username).toBe(name)
      expect(created.textname).toBe('Test')

      await client.disableClient(name)
      expect((await client.getClient(name)).disabled).toBe(true)
      await client.enableClient(name)
      expect((await client.getClient(name)).disabled).toBeFalsy()
    } finally {
      await client.deleteClient(name)
    }
    const after = await client.listClients(false)
    expect(after.items).not.toContain(name)
  })

  it('compares predicted group ACLs to MQTT 5 decisions and verifies an edit', async () => {
    const name = 'check-' + crypto.randomUUID()
    const secret = crypto.randomUUID()
    const url = `mqtt://${host}:${port}`
    const original = { acltype: 'subscribePattern', topic: name + '/#', priority: 0, allow: true } as const
    const replacement = { ...original, priority: 1 }
    const cleanup: Array<() => Promise<void>> = []
    try {
      await client.createRole({
        rolename: name,
        acls: [
          original,
          { acltype: 'unsubscribePattern', topic: name + '/#', priority: 0, allow: true },
          { acltype: 'subscribeLiteral', topic: name + '/blocked', priority: 0, allow: false },
          { acltype: 'publishClientSend', topic: name + '/#', priority: 0, allow: true },
          { acltype: 'publishClientSend', topic: name + '/blocked', priority: 20, allow: false },
          { acltype: 'publishClientReceive', topic: name + '/#', priority: 1, allow: true },
        ],
      })
      cleanup.unshift(() => client.deleteRole(name))
      await client.editRoleAcl(name, original, replacement)
      await client.createGroup({ groupname: name, roles: [{ rolename: name, priority: 2 }] })
      cleanup.unshift(() => client.deleteGroup(name))
      await client.createClient({ username: name, password: secret })
      cleanup.unshift(() => client.deleteClient(name))
      await client.addGroupClient(name, name, 3)
      const device = await mqtt.connectAsync(url, { username: name, password: secret, protocolVersion: 5, reconnectPeriod: 0, connectTimeout: 3000 })
      cleanup.unshift(async () => {
        await device.endAsync(true)
      })
      const snapshot = {
        client: await client.getClient(name),
        roles: (await client.listRoles(true)).items,
        groups: (await client.listGroups(true)).items,
        defaults: await client.getDefaultAclAccess(),
      }
      for (const suffix of ['ok', 'blocked']) {
        const topic = name + '/' + suffix
        const result = evaluatePermissions({ username: name, topic, operation: 'all', version: '2.0' }, snapshot)
        expect(result[0]?.source?.group?.groupname).toBe(name)
        expect(result[0]?.allow).toBe(suffix === 'ok')
        expect(result[2]?.allow).toBe(suffix === 'ok')
        const grants = await device.subscribeAsync(topic, { qos: 1 }).catch((error: Error) => {
          if (!/denied|not authorized|subscribe.*fail/i.test(error.message)) throw error
          return []
        })
        expect(grants.some((g) => g.qos < 128)).toBe(result[2]?.allow)
        const received: string[] = []
        device.on('message', (topic) => received.push(topic))
        const sent = await device.publishAsync(topic, 'test', { qos: 1 }).then(
          () => true,
          (error: Error) => {
            if (!/not authorized/i.test(error.message)) throw error
            return false
          },
        )
        expect(sent).toBe(result[0]?.allow)
        if (sent) {
          await expect.poll(() => received.includes(topic), { timeout: 2000 }).toBe(result[1]?.allow)
          const unsub = await device.unsubscribeAsync(topic)
          expect(unsub?.cmd === 'unsuback' && unsub.granted[0] === 0).toBe(result[3]?.allow)
        }
      }
    } finally {
      const errors: unknown[] = []
      for (const remove of cleanup)
        try {
          await remove()
        } catch (e) {
          errors.push(e)
        }
      if (errors.length) throw new AggregateError(errors, 'Unable to remove test resources')
    }
  }, 15000)

  it('runs two identical commands concurrently against the broker', async () => {
    const [a, b] = await Promise.all([client.listClients(false), client.listClients(false)])
    expect(a.total).toBe(b.total)
  })
})
