import { writeFile, readFile, readdir, mkdtemp, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { History } from './history.js'

it('retains the newest events in order across restarts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'easy-mqtt-audit-'))
  const config = { directory, limit: 2, stdout: false }
  try {
    const history = new History(config)
    for (const target of ['old', 'new', 'latest']) {
      await history.record({ actor: 'test', target, status: 200, action: 'Create role', at: new Date().toISOString() })
    }
    const stored = await new History(config).list()
    expect(stored.events.map((e) => e.target)).toEqual(['latest', 'new'])
    expect(stored.unhealthy).toBe(false)
  } finally {
    await unlink(join(directory, 'audit.json'))
    await rmdir(directory)
  }
})

it('preserves invalid records separately and resumes recording', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'easy-mqtt-audit-'))
  const config = { directory, limit: 10, stdout: false }
  try {
    const raw = '[{"action":123}]'
    await writeFile(join(directory, 'audit.json'), raw)
    const history = new History(config)
    await history.record({ actor: 'test', target: 'role', status: 200, action: 'Create role', at: new Date().toISOString() })
    expect((await history.list()).unhealthy).toBe(true)
    expect((await new History(config).list()).events).toHaveLength(1)
    const invalid = (await readdir(directory)).find((name) => name.startsWith('audit.invalid-'))
    expect(await readFile(join(directory, invalid!), 'utf8')).toBe(raw)
  } finally {
    for (const name of await readdir(directory)) await unlink(join(directory, name))
    await rmdir(directory)
  }
})
