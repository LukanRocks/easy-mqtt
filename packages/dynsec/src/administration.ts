import type { Client, Group } from './schemas.js'

export interface RoleUsage {
  direct: string[]
  groups: string[]
  inherited: string[]
  affected: string[]
}

export function roleUsageIndex(clients: Client[], groups: Group[]) {
  const index = new Map<string, RoleUsage>()
  const byGroup = new Map(groups.map((g) => [g.groupname, g.roles ?? []]))
  function usage(name: string) {
    let entry = index.get(name)
    if (!entry) {
      entry = { direct: [], groups: [], inherited: [], affected: [] }
      index.set(name, entry)
    }
    return entry
  }
  for (const group of groups) for (const r of group.roles ?? []) usage(r.rolename).groups.push(group.groupname)
  for (const client of clients) {
    const direct = new Set(client.roles?.map((r) => r.rolename))
    const inherited = new Set((client.groups ?? []).flatMap((g) => (byGroup.get(g.groupname) ?? []).map((r) => r.rolename)))
    for (const name of direct) usage(name).direct.push(client.username)
    for (const name of inherited) usage(name).inherited.push(client.username)
    for (const name of new Set([...direct, ...inherited])) usage(name).affected.push(client.username)
  }
  return index
}

export interface Activity {
  action: string
  target: string
  before?: string
  after?: string
}
export interface AuditEvent extends Activity {
  at: string
  actor: string
  status: number
}
