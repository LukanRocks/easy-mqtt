import { hc } from 'hono/client'
import type { AppType } from '@easy-mqtt/server'
import type { AuditEvent, Acl, DefaultAcl, Client, Group, ListResponse, Role, PermissionQuery, Decision, RoleAccess } from '@easy-mqtt/dynsec'

export const rpc = hc<AppType>('/')

export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

// Hono substitutes path parameters verbatim.
function pathSegment(value: string) {
  if (!value || value === '.' || value === '..') throw new ApiError('Invalid resource name', 400)
  return encodeURIComponent(value)
}

async function unwrap<T>(promise: Promise<Response>): Promise<T> {
  const res = await promise
  if (!res.ok) {
    let message = res.statusText || `request failed (${res.status})`
    try {
      const body = (await res.json()) as { error?: string }
      if (typeof body?.error === 'string') message = body.error
      else if (res.status === 400) message = 'Invalid input. Check your values and try again.'
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(message, res.status)
  }
  return (await res.json()) as T
}

export const api = {
  admin: {
    audit: () => unwrap<{ events: AuditEvent[]; unhealthy: boolean }>(rpc.api.admin.audit.$get()),
  },
  auth: {
    login: (username: string, password: string) => unwrap<{ username: string }>(rpc.api.auth.login.$post({ json: { username, password } })),
    logout: () => unwrap<{ ok: true }>(rpc.api.auth.logout.$post()),
    me: () => unwrap<{ username: string }>(rpc.api.auth.me.$get()),
  },
  clients: {
    list: () => unwrap<ListResponse<Client>>(rpc.api.clients.$get()),
    get: (username: string) => unwrap<Client>(rpc.api.clients[':username'].$get({ param: { username: pathSegment(username) } })),
    create: (client: Client) => unwrap(rpc.api.clients.$post({ json: client })),
    update: (username: string, client: Partial<Client> & { original: Partial<Client> }) =>
      unwrap(rpc.api.clients[':username'].$put({ param: { username: pathSegment(username) }, json: client })),
    remove: (username: string) => unwrap(rpc.api.clients[':username'].$delete({ param: { username: pathSegment(username) } })),
    enable: (username: string) => unwrap(rpc.api.clients[':username'].enable.$post({ param: { username: pathSegment(username) } })),
    disable: (username: string) => unwrap(rpc.api.clients[':username'].disable.$post({ param: { username: pathSegment(username) } })),
    setPassword: (username: string, password: string) => unwrap(rpc.api.clients[':username'].password.$post({ param: { username: pathSegment(username) }, json: { password } })),
    addRole: (username: string, rolename: string, priority?: number) =>
      unwrap(rpc.api.clients[':username'].roles.$post({ param: { username: pathSegment(username) }, json: { rolename, priority } })),
    removeRole: (username: string, rolename: string) =>
      unwrap(rpc.api.clients[':username'].roles[':rolename'].$delete({ param: { username: pathSegment(username), rolename: pathSegment(rolename) } })),
  },
  groups: {
    list: () => unwrap<ListResponse<Group>>(rpc.api.groups.$get()),
    get: (groupname: string) => unwrap<Group>(rpc.api.groups[':groupname'].$get({ param: { groupname: pathSegment(groupname) } })),
    create: (group: Group) => unwrap(rpc.api.groups.$post({ json: group })),
    update: (groupname: string, group: Partial<Group> & { original: Partial<Group> }) =>
      unwrap(rpc.api.groups[':groupname'].$put({ param: { groupname: pathSegment(groupname) }, json: group })),
    remove: (groupname: string) => unwrap(rpc.api.groups[':groupname'].$delete({ param: { groupname: pathSegment(groupname) } })),
    addClient: (groupname: string, username: string, priority?: number) =>
      unwrap(rpc.api.groups[':groupname'].clients.$post({ param: { groupname: pathSegment(groupname) }, json: { username, priority } })),
    removeClient: (groupname: string, username: string) =>
      unwrap(rpc.api.groups[':groupname'].clients[':username'].$delete({ param: { groupname: pathSegment(groupname), username: pathSegment(username) } })),
    addRole: (groupname: string, rolename: string, priority?: number) =>
      unwrap(rpc.api.groups[':groupname'].roles.$post({ param: { groupname: pathSegment(groupname) }, json: { rolename, priority } })),
    removeRole: (groupname: string, rolename: string) =>
      unwrap(rpc.api.groups[':groupname'].roles[':rolename'].$delete({ param: { groupname: pathSegment(groupname), rolename: pathSegment(rolename) } })),
  },
  roles: {
    list: () => unwrap<ListResponse<Role>>(rpc.api.roles.$get()),
    get: (rolename: string) => unwrap<Role>(rpc.api.roles[':rolename'].$get({ param: { rolename: pathSegment(rolename) } })),
    create: (role: Role) => unwrap(rpc.api.roles.$post({ json: role })),
    update: (rolename: string, role: Partial<Role> & { original: Partial<Role> }) =>
      unwrap(rpc.api.roles[':rolename'].$put({ param: { rolename: pathSegment(rolename) }, json: role })),
    remove: (rolename: string) => unwrap(rpc.api.roles[':rolename'].$delete({ param: { rolename: pathSegment(rolename) } })),
    addAcl: (rolename: string, acl: Acl) => unwrap(rpc.api.roles[':rolename'].acls.$post({ param: { rolename: pathSegment(rolename) }, json: acl })),
    editAcl: (rolename: string, original: Acl, replacement: Acl) =>
      unwrap(rpc.api.roles[':rolename'].acls.$put({ param: { rolename: pathSegment(rolename) }, json: { original, replacement } })),
    removeAcl: (rolename: string, { acltype, topic, allow, priority }: Acl) =>
      unwrap(
        rpc.api.roles[':rolename'].acls.$delete({
          param: { rolename: pathSegment(rolename) },
          query: { acltype, topic, allow: String(allow) as 'true' | 'false', priority: String(priority) },
        }),
      ),
  },
  defaultAcl: {
    get: () => unwrap<DefaultAcl[]>(rpc.api['default-acl'].$get()),
    set: (json: { acls: DefaultAcl[]; original: DefaultAcl[] }) => unwrap(rpc.api['default-acl'].$put({ json })),
  },
  access: {
    effective: (query: PermissionQuery) => unwrap<Decision[]>(rpc.api.access.effective.$get({ query })),
    check: (topic: string) => unwrap<RoleAccess[]>(rpc.api.access.$get({ query: { topic } })),
  },
}
