import { z } from 'zod'
import { unlink, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AuditEvent } from '@easy-mqtt/dynsec'

const auditFile = z.array(
  z.object({
    actor: z.string(),
    action: z.string(),
    target: z.string(),
    at: z.string().datetime(),
    status: z.number().int().min(100).max(599),
    before: z.string().optional(),
    after: z.string().optional(),
  }),
)

export interface HistoryConfig {
  directory: string
  limit: number
  stdout: boolean
}

// Admin writes are serialized by ConfigurationQueue. Atomic replacement keeps
// readers on a complete file even if the server stops during a write.
export class History {
  private events?: AuditEvent[]

  private unhealthy = false
  private recovered = false
  constructor(private readonly config?: HistoryConfig) {}

  private async save(name: string, data: unknown) {
    if (!this.config) return
    await mkdir(this.config.directory, { recursive: true, mode: 0o700 })
    const target = join(this.config.directory, name)
    const tmp = target + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
      await rename(tmp, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await unlink(tmp).catch(() => {})
      throw error
    }
  }

  private async load(): Promise<AuditEvent[]> {
    if (!this.config) return []
    const file = join(this.config.directory, 'audit.json')
    let raw: string
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    try {
      return auditFile.parse(JSON.parse(raw)).slice(0, this.config.limit)
    } catch {
      await rename(file, join(this.config.directory, 'audit.invalid-' + randomUUID() + '.json'))
      this.recovered = true
      console.error('Invalid Easy-MQTT audit history preserved separately. Starting a new log.')
      return []
    }
  }

  async list() {
    this.events ??= await this.load()
    return { events: this.events, unhealthy: this.unhealthy || this.recovered }
  }

  async record(event: AuditEvent) {
    if (this.config?.stdout) console.log(JSON.stringify({ event: 'easy-mqtt.audit', ...event }))
    try {
      const { events } = await this.list()
      this.events = [event, ...events].slice(0, this.config?.limit ?? 2000)
      await this.save('audit.json', this.events)
      this.unhealthy = false
    } catch {
      // Never tell the caller to repeat an already completed broker mutation.
      this.unhealthy = true
      console.error('Unable to persist Easy-MQTT audit history')
    }
  }
}
