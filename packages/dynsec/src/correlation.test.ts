import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { MqttClient } from 'mqtt'
import { DynsecClient } from './client.js'

const RESPONSE_TOPIC = '$CONTROL/dynamic-security/v1/response'

/**
 * A fake mqtt.js client that captures published commands and lets a test emit
 * responses back. Only the surface DynsecClient touches is implemented.
 */
class FakeMqtt extends EventEmitter {
  published: Array<{ command: string; correlationData: string }> = []

  async subscribeAsync(): Promise<void> {}

  async publishAsync(_topic: string, payload: string): Promise<void> {
    const { commands } = JSON.parse(payload)
    for (const c of commands) {
      this.published.push(c)
    }
  }

  respond(responses: unknown[]): void {
    this.emit('message', RESPONSE_TOPIC, Buffer.from(JSON.stringify({ responses })))
  }
}

function makeClient() {
  const fake = new FakeMqtt()
  const client = new DynsecClient(fake as unknown as MqttClient, { timeoutMs: 500 })
  return { fake, client }
}

/** Wait until at least `count` commands have been published (past the async subscribe). */
async function waitForPublished(fake: FakeMqtt, count: number): Promise<void> {
  for (let i = 0; i < 100 && fake.published.length < count; i++) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

describe('DynsecClient correlation', () => {
  it('matches responses to requests by correlationData', async () => {
    const { fake, client } = makeClient()
    const p = client.getAnonymousGroup()
    await waitForPublished(fake, 1)
    const { correlationData } = fake.published[0]!
    fake.respond([{ command: 'getAnonymousGroup', correlationData, data: { group: { groupname: 'anon' } } }])
    await expect(p).resolves.toBe('anon')
  })

  it('handles two in-flight calls of the SAME command concurrently', async () => {
    // This is the scenario the reference client could not handle: it keyed
    // pending calls by command name and threw on the second one.
    const { fake, client } = makeClient()
    const p1 = client.listClients(true)
    const p2 = client.listClients(true)
    await waitForPublished(fake, 2)

    expect(fake.published).toHaveLength(2)
    const [c1, c2] = fake.published
    expect(c1!.correlationData).not.toBe(c2!.correlationData)

    // Respond out of order.
    fake.respond([
      {
        command: 'listClients',
        correlationData: c2!.correlationData,
        data: { clients: [{ username: 'second' }], totalCount: 1 },
      },
    ])
    fake.respond([
      {
        command: 'listClients',
        correlationData: c1!.correlationData,
        data: { clients: [{ username: 'first' }], totalCount: 1 },
      },
    ])

    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.items).toEqual([{ username: 'first' }])
    expect(r2.items).toEqual([{ username: 'second' }])
  })

  it('throws DynsecError when the response carries an error', async () => {
    const { fake, client } = makeClient()
    const p = client.deleteClient('ghost')
    await waitForPublished(fake, 1)
    const { correlationData } = fake.published[0]!
    fake.respond([{ command: 'deleteClient', correlationData, error: 'Client not found' }])
    await expect(p).rejects.toThrow('Client not found')
  })

  it('times out when no response arrives', async () => {
    const { client } = makeClient()
    await expect(client.getAnonymousGroup()).rejects.toThrow(/timed out/)
  })

  it('falls back to command-name matching when correlationData is absent', async () => {
    const { fake, client } = makeClient()
    const p = client.getAnonymousGroup()
    await waitForPublished(fake, 1)
    // Broker echoes no correlationData.
    fake.respond([{ command: 'getAnonymousGroup', data: { group: { groupname: 'anon' } } }])
    await expect(p).resolves.toBe('anon')
  })
})

describe('ACL administration', () => {
  const original = { acltype: 'subscribePattern', topic: 'sensor/#', priority: 0, allow: false } as const
  const other = { ...original, topic: 'devices/#' }
  it('edits the latest list in one write and preserves other ACLs and priority zero', async () => {
    const { fake, client } = makeClient()
    const replacement = { ...original, topic: 'sensors/#', allow: true }
    const request = client.editRoleAcl('test', original, replacement)
    await waitForPublished(fake, 1)
    fake.respond([{ ...fake.published[0], data: { role: { rolename: 'test', acls: [other, original] } } }])
    await waitForPublished(fake, 2)
    expect(fake.published[1]).toMatchObject({ command: 'modifyRole', rolename: 'test', acls: [other, replacement] })
    fake.respond([fake.published[1]])
    await waitForPublished(fake, 3)
    fake.respond([{ ...fake.published[2], data: { role: { rolename: 'test', acls: [replacement, other] } } }])
    await request
  })
  it.each([
    { name: 'removed', acls: [] },
    { name: 'changed', acls: [{ ...original, allow: true }] },
    { name: 'duplicate', acls: [original, other] },
  ])('does not write a $name ACL', async ({ acls }) => {
    const { fake, client } = makeClient()
    const request = client.editRoleAcl('test', original, other)
    await waitForPublished(fake, 1)
    fake.respond([{ ...fake.published[0], data: { role: { rolename: 'test', acls } } }])
    await expect(request).rejects.toThrow(/changed|already exists/)
    expect(fake.published).toHaveLength(1)
  })
  it('reads all defaults and sends a topic-free partial update', async () => {
    const { fake, client } = makeClient()
    const acls = ['publishClientSend', 'publishClientReceive', 'subscribe', 'unsubscribe'].map((acltype) => ({ acltype, allow: false }))
    const read = client.getDefaultAclAccess()
    await waitForPublished(fake, 1)
    fake.respond([{ ...fake.published[0], data: { acls } }])
    await expect(read).resolves.toEqual(acls)
    const changes = [{ acltype: 'subscribe' as const, allow: true }]
    const write = client.setDefaultAclAccess(changes)
    await waitForPublished(fake, 2)
    expect(fake.published[1]).toMatchObject({ command: 'setDefaultACLAccess', acls: changes })
    fake.respond([fake.published[1]])
    await write
  })
  it('rejects incomplete defaults', async () => {
    const { fake, client } = makeClient()
    const read = client.getDefaultAclAccess()
    await waitForPublished(fake, 1)
    fake.respond([{ ...fake.published[0], data: { acls: [] } }])
    await expect(read).rejects.toThrow(/Invalid default/)
  })
  it('ignores another correlated response to the same command', async () => {
    const { fake, client } = makeClient()
    const result = client.getRole('test')
    await waitForPublished(fake, 1)
    fake.respond([
      { command: 'getRole', correlationData: 'unrelated', data: { role: { rolename: 'other' } } },
      { ...fake.published[0], data: { role: { rolename: 'test' } } },
    ])
    expect((await result).rolename).toBe('test')
  })
})

it('rejects outstanding work while subscribing or publishing on a closed connection', async () => {
  const { fake, client } = makeClient()
  fake.subscribeAsync = () => new Promise(() => {})
  const first = client.getRole('first')
  client.dispose()
  await expect(first).rejects.toThrow('disposed')
  const second = makeClient()
  second.fake.publishAsync = async () => {
    second.client.dispose()
    await new Promise(() => {})
  }
  await expect(second.client.getRole('second')).rejects.toThrow('disposed')
})
it('reports a conflict if an acknowledged ACL edit did not persist', async () => {
  const { fake, client } = makeClient()
  const original = { acltype: 'subscribeLiteral', topic: 'sensors/#', allow: true, priority: 0 } as const
  const edit = client.editRoleAcl('test', original, { ...original, allow: false })
  const data = { role: { rolename: 'test', acls: [original] } }
  await waitForPublished(fake, 1)
  fake.respond([{ ...fake.published[0], data }])
  await waitForPublished(fake, 2)
  fake.respond([fake.published[1]])
  await waitForPublished(fake, 3)
  fake.respond([{ ...fake.published[2], data }])
  await expect(edit).rejects.toThrow(/verification failed/)
})
