import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import mqtt from 'mqtt'
import { MqttPool, PoolFullError } from './mqtt-pool.js'

vi.mock('mqtt', () => ({ default: { connect: vi.fn() } }))

class Socket extends EventEmitter {
  connected = false
  end = vi.fn(() => {
    this.connected = false
    this.emit('close')
  })
  open() {
    this.connected = true
    this.emit('connect')
  }
}
const a = { username: 'test', password: 'first' }
const b = { ...a, password: 'second' }
let pool: MqttPool
let sockets: Socket[]
beforeEach(() => {
  vi.useFakeTimers()
  sockets = []
  vi.mocked(mqtt.connect).mockImplementation(() => {
    const socket = new Socket()
    sockets.push(socket)
    return socket as unknown as ReturnType<typeof mqtt.connect>
  })
  pool = new MqttPool({ maxConnections: 1, connectionIdleMs: 1000, commandTimeoutMs: 500, mqttHost: 'localhost', mqttPort: 1883 })
})
afterEach(() => {
  pool.dispose()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('MQTT pool', () => {
  it('shares simultaneous connects and reserves a slot during login', async () => {
    const both = Promise.all([pool.getClient(a), pool.getClient(a)])
    await expect(pool.getClient(b)).rejects.toBeInstanceOf(PoolFullError)
    expect(sockets).toHaveLength(1)
    sockets[0]!.open()
    const [first, second] = await both
    expect(first).toBe(second)
    expect(await pool.getClient(a)).toBe(first)
    expect(mqtt.connect).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ clientId: expect.stringMatching(/^easy-mqtt-admin-[0-9a-f-]{36}$/) }))
  })
  it('releases failed connections and ignores late events from old sockets', async () => {
    const first = pool.getClient(a)
    sockets[0]!.emit('error', new Error('failed'))
    await expect(first).rejects.toThrow('failed')
    const second = pool.getClient(a)
    sockets[1]!.open()
    sockets[0]!.emit('close')
    expect(await pool.getClient(a)).toBe(await second)
    sockets[1]!.emit('close')
    expect(sockets[1]!.end).toHaveBeenCalledOnce()
  })
  it('invalidates old credentials and refuses commands after disposal', async () => {
    const ready = pool.getClient(a)
    sockets[0]!.open()
    const dynsec = await ready
    pool.invalidate(a.username)
    await expect(dynsec.getClient('test')).rejects.toThrow('disposed')
    const next = pool.getClient(b)
    sockets[1]!.open()
    expect(await next).not.toBe(dynsec)
  })
  it('expires idle clients but protects active tasks', async () => {
    const ready = pool.getClient(a)
    sockets[0]!.open()
    await pool.use(await ready, async () => {
      vi.advanceTimersByTime(2000)
      expect(sockets[0]!.end).not.toHaveBeenCalled()
    })
    vi.advanceTimersByTime(1000)
    expect(sockets[0]!.end).toHaveBeenCalledOnce()
  })
  it('cancels a hung connection and shuts down pending work', async () => {
    const ready = pool.getClient(a)
    vi.advanceTimersByTime(500)
    await expect(ready).rejects.toThrow(/timed out/)
    const retry = pool.getClient(a)
    pool.dispose()
    await expect(retry).rejects.toThrow(/closed/)
    await expect(pool.getClient(a)).rejects.toThrow(/disposed/)
  })
})

it('expires an idle connection even before the next timer tick', async () => {
  const first = pool.getClient(a)
  sockets[0]!.open()
  await first
  vi.setSystemTime(Date.now() + 1001)
  const next = pool.getClient(a)
  expect(sockets).toHaveLength(2)
  sockets[1]!.open()
  expect(await next).not.toBe(await first)
})
