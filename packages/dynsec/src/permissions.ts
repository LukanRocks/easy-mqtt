import { z } from 'zod'
import { topicFilterSchema, DEFAULT_ACL_TYPES, type Client, type Role, type Group, type DefaultAcl, type Acl, type RolePriority, type GroupPriority } from './schemas.js'

export const permissionQuerySchema = z
  .object({
    username: z.string().min(1),
    topic: topicFilterSchema,
    clientid: z.string().optional(),
    version: z.enum(['2.0', '2.1']),
    operation: z.enum(['all', ...DEFAULT_ACL_TYPES]),
  })
  .superRefine(({ topic, operation }, ctx) => {
    const levels = topic.split('/')
    if (operation.startsWith('publish') && /[+#]/.test(topic)) ctx.addIssue({ code: 'custom', message: 'Publishing and receiving require a concrete topic.' })
    if (topic.startsWith('$share/') && (!levels[1] || /[+#]/.test(levels[1]) || !levels.slice(2).join('/')))
      ctx.addIssue({ code: 'custom', message: 'Invalid shared subscription filter.' })
  })
export type PermissionQuery = z.infer<typeof permissionQuerySchema>
type Operation = DefaultAcl['acltype']
interface Source {
  role: RolePriority
  group?: GroupPriority
}
export interface Decision {
  operation: Operation
  allow: boolean | null
  reason: string
  checked?: Source[]
  source?: Source
  acl?: Acl
}
interface Snapshot {
  client: Client
  groups: Group[]
  roles: Role[]
  defaults: DefaultAcl[]
}

// Mosquitto orders equal-priority assignments using bytewise name order.
function ordered<T extends { priority: number }>(items: T[] | undefined, name: (v: T) => string) {
  // The wire protocol can omit a default priority.
  const encoder = new TextEncoder()
  const normalized = (items ?? []).map((item) => ({ ...item, priority: item.priority ?? -1 }))
  return normalized.sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority
    const left = encoder.encode(name(a)),
      right = encoder.encode(name(b))
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      if (left[i] !== right[i]) return left[i]! - right[i]!
    }
    return left.length - right.length
  })
}

// A requested filter must fit inside the ACL. In particular + cannot cover #.
// Keep substitutions as single levels, never interpret identity data as wildcards.
function matches(filter: string, topic: string, query: PermissionQuery, id: string | undefined) {
  if (filter.startsWith('$') !== topic.startsWith('$')) return false
  const rule = filter.split('/')
  const levels = topic.split('/')
  let unknown = false
  for (let i = 0; i < rule.length; i++) {
    const token = rule[i]
    const value = levels[i]
    if (token === '#') return unknown ? null : true
    if (value === undefined || value === '#') return false
    if (token === '+') continue
    if (query.version === '2.1' && (token === '%u' || token === '%c')) {
      if (!value || value === '+') return false
      const expected = token === '%u' ? query.username : id
      if (!expected) unknown = true
      else if (value !== expected) return false
    } else if (token !== value) return false
  }
  return levels.length !== rule.length ? false : unknown ? null : true
}

export function evaluatePermissions(query: PermissionQuery, { client, groups, roles, defaults }: Snapshot): Decision[] {
  const roleMap = new Map(roles.map((r) => [r.rolename, r]))
  const groupMap = new Map(groups.map((g) => [g.groupname, g]))
  const assignments: Source[] = ordered(client.roles, (r) => r.rolename).map((role) => ({ role }))
  let missingGroup = false
  for (const membership of ordered(client.groups, (g) => g.groupname)) {
    const group = groupMap.get(membership.groupname)
    if (!group) {
      missingGroup = true
      break
    }
    for (const role of ordered(group.roles, (r) => r.rolename)) assignments.push({ group: membership, role })
  }
  const operations = query.operation === 'all' ? DEFAULT_ACL_TYPES : [query.operation]
  return operations.map((operation): Decision => {
    const publish = operation === 'publishClientSend' || operation === 'publishClientReceive'
    if (publish && /[+#]/.test(query.topic)) return { operation, allow: null, reason: 'Requires a concrete topic.' }
    if (client.disabled) return { operation, allow: false, reason: 'Client disabled.' }
    if (client.clientid && query.clientid && query.clientid !== client.clientid) return { operation, allow: false, reason: 'Client ID does not match the account restriction.' }
    // The broker checks the complete filter before splitting shared subscriptions.
    const topic = query.topic
    if (publish && topic.startsWith('$share')) return { operation, allow: false, reason: 'Shared filters are for subscriptions only.' }
    if (operation === 'publishClientSend' && topic.startsWith('$SYS') && !/^\$SYS\/broker\/connection\/[^/]*\/state$/.test(topic))
      return { operation, allow: false, reason: 'The broker protects system topics.' }
    const checked: Source[] = []
    for (const source of assignments) {
      checked.push(source)
      const role = roleMap.get(source.role.rolename)
      if (!role) return { operation, checked, source, allow: null, reason: 'Role data unavailable. Refresh and retry.' }
      const acls = role.acls ?? []
      // In each role literal subscription checks precede patterns, regardless of priority.
      const literal = !publish && acls.find((a) => a.acltype === operation + 'Literal' && a.topic === topic)
      if (literal) return { operation, checked, source, acl: literal, allow: literal.allow, reason: 'Exact subscription filter.' }
      const type = publish ? operation : operation + 'Pattern'
      // Stable sort preserves broker order for ties.
      for (const acl of acls.filter((a) => a.acltype === type).sort((a, b) => b.priority - a.priority)) {
        const match = matches(acl.topic, topic, query, client.clientid || query.clientid)
        if (match === null) return { operation, checked, source, acl, allow: null, reason: 'Enter the MQTT client ID to evaluate %c.' }
        if (match) return { operation, checked, source, acl, allow: acl.allow, reason: 'First matching ACL.' }
      }
    }
    if (missingGroup) return { operation, checked, allow: null, reason: 'Group data unavailable. Refresh and retry.' }
    if (topic.startsWith('$CONTROL')) return { operation, checked, allow: false, reason: 'Control topics require an explicit grant.' }
    const fallback = defaults.find((a) => a.acltype === operation)
    return { operation, checked, allow: fallback?.allow ?? null, reason: fallback ? 'Default ACL. No role rule matched.' : 'Default ACL unavailable.' }
  })
}
