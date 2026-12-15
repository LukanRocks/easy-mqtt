import type { Activity } from '@easy-mqtt/dynsec'
import { History } from './history.js'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { zValidator } from '@hono/zod-validator'
import {
  DynsecConflictError,
  DynsecClient,
  DynsecError,
  DynsecProtocolError,
  DynsecTimeoutError,
  evaluatePermissions,
  permissionQuerySchema,
  resolveAccess,
  type Client,
  type Group,
  type Role,
} from '@easy-mqtt/dynsec'
import type { Config } from './config.js'
import { ConfigurationQueue, checkState, modifyChecked } from './config-mutations.js'
import { PoolFullError, MqttPool } from './mqtt-pool.js'
import { SESSION_COOKIE, sealSession, unsealSession } from './session.js'
import {
  accessQuerySchema,
  addGroupClientSchema,
  addRoleSchema,
  aclSchema,
  createClientSchema,
  createGroupSchema,
  createRoleSchema,
  defaultAclSchema,
  editAclSchema,
  loginSchema,
  modifyClientSchema,
  modifyGroupSchema,
  modifyRoleSchema,
  passwordSchema,
  removeAclSchema,
} from './validators.js'

type Env = {
  Variables: {
    dynsec: DynsecClient
    username: string
    activity?: Activity
  }
}

// Module-level state, wired up by configureApp() before the server starts.
let config: Config
let pool: MqttPool
let history: History
const writes = new ConfigurationQueue()

export function configureApp(cfg: Config): MqttPool {
  config = cfg
  history = new History(cfg.history)
  pool = new MqttPool(cfg)
  return pool
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'Lax' as const,
    secure: config.cookieSecure,
    path: '/',
    maxAge: config.sessionTtlSeconds,
  }
}

/** Require a valid session; attach the pooled DynsecClient to the context. */
const auth = createMiddleware<Env>(async (c, next) => {
  c.header('Cache-Control', 'no-store')
  const cookie = getCookie(c, SESSION_COOKIE)
  const session = cookie ? await unsealSession(cookie, config.sessionSecret) : null
  if (!session) return c.json({ error: 'unauthenticated' }, 401)

  const age = Math.floor(Date.now() / 1000) - session.iat
  if (!Number.isSafeInteger(session.iat) || age < 0 || age >= config.sessionTtlSeconds) {
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ error: 'session expired' }, 401)
  }

  try {
    const dynsec = await pool.getClient({
      username: session.username,
      password: session.password,
    })
    c.set('dynsec', dynsec)
    c.set('username', session.username)
  } catch (error) {
    if (error instanceof PoolFullError) throw error
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ error: 'broker connection failed' }, 502)
  }
  await pool.use(c.get('dynsec'), next)
})

// Queue after input validation so an incomplete request body cannot hold the lock.
const coordinated = createMiddleware<Env>(async (c, next) => {
  await writes.run(async () => {
    try {
      await next()
    } finally {
      const event = c.get('activity')
      if (event) await history.record({ ...event, actor: c.get('username'), at: new Date().toISOString(), status: c.res.status })
    }
  })
})

// Only validated configuration fields are eligible for logging. Never serialize
// a request, a credentials object, or an error message.
function summary(value: unknown) {
  if (value === undefined) return undefined
  const text = JSON.stringify(value)
  return text.length > 2048 ? text.slice(0, 2048) + '...' : text
}

const auth_routes = new Hono<Env>()
  .post('/login', zValidator('json', loginSchema), async (c) => {
    const { username, password } = c.req.valid('json')
    let dynsec: DynsecClient | undefined
    try {
      dynsec = await pool.getClient({ username, password })
      // Cheap admin-capability probe, mirroring the reference login flow.
      const connected = dynsec
      await pool.use(connected, () => connected.listClients(false, 0, 0))
    } catch (error) {
      if (error instanceof PoolFullError) throw error
      if (dynsec) pool.discard(dynsec)
      return c.json({ error: 'invalid username, password, or no access to $CONTROL' }, 401)
    }
    const sealed = await sealSession({ username, password, iat: Math.floor(Date.now() / 1000) }, config.sessionSecret)
    setCookie(c, SESSION_COOKIE, sealed, cookieOptions())
    return c.json({ username })
  })
  .post('/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })
  .get('/me', auth, (c) => c.json({ username: c.get('username') }))

const client_routes = new Hono<Env>()
  .use('*', auth)
  .get('/', async (c) => c.json(await c.get('dynsec').listClients(true)))
  .post('/', zValidator('json', createClientSchema), coordinated, async (c) => {
    c.set('activity', { action: 'Create client', target: c.req.valid('json').username })
    const broker = c.get('dynsec')
    const client = c.req.valid('json')
    if (client.disabled) {
      // Some brokers ignore disabled on create. Never expose the requested
      // credentials until the new account is confirmed disabled.
      await broker.createClient({ ...client, password: crypto.randomUUID() })
      await broker.disableClient(client.username)
      checkState((await broker.getClient(client.username)).disabled === true, true)
      if (client.password !== undefined) await broker.setClientPassword(client.username, client.password)
    } else await broker.createClient(client)
    return c.json({ ok: true }, 201)
  })
  .get('/:username', async (c) => c.json(await c.get('dynsec').getClient(c.req.param('username'))))
  .put('/:username', zValidator('json', modifyClientSchema), coordinated, async (c) => {
    const { original, ...patch } = c.req.valid('json')
    const broker = c.get('dynsec')
    const username = c.req.param('username')
    c.set('activity', {
      action: 'Update client',
      target: username,
      before: summary(original),
      after: summary({ textdescription: patch.textdescription, roles: patch.roles, groups: patch.groups, clientid: patch.clientid, disabled: patch.disabled }),
    })
    let attempted = false
    try {
      await modifyChecked<Client>(
        () => broker.getClient(username),
        patch,
        original,
        async () => {
          attempted = true
          const { disabled, ...fields } = patch
          if (disabled === true) await broker.disableClient(username)
          if (Object.keys(fields).length) await broker.modifyClient({ ...fields, username })
          if (disabled === false) await broker.enableClient(username)
        },
      )
    } finally {
      if (attempted && (patch.password !== undefined || patch.disabled || patch.clientid !== undefined)) pool.invalidate(username)
    }
    return c.json({ ok: true })
  })
  .delete('/:username', coordinated, async (c) => {
    c.set('activity', { action: 'Delete client', target: c.req.param('username') })
    try {
      await c.get('dynsec').deleteClient(c.req.param('username'))
    } finally {
      pool.invalidate(c.req.param('username'))
    }
    return c.json({ ok: true })
  })
  .post('/:username/enable', coordinated, async (c) => {
    c.set('activity', { action: 'Enable client', target: c.req.param('username') })
    await c.get('dynsec').enableClient(c.req.param('username'))
    return c.json({ ok: true })
  })
  .post('/:username/disable', coordinated, async (c) => {
    c.set('activity', { action: 'Disable client', target: c.req.param('username') })
    try {
      await c.get('dynsec').disableClient(c.req.param('username'))
    } finally {
      pool.invalidate(c.req.param('username'))
    }
    return c.json({ ok: true })
  })
  .post('/:username/password', zValidator('json', passwordSchema), coordinated, async (c) => {
    c.set('activity', { action: 'Change password', target: c.req.param('username') })
    try {
      await c.get('dynsec').setClientPassword(c.req.param('username'), c.req.valid('json').password)
    } finally {
      pool.invalidate(c.req.param('username'))
    }
    return c.json({ ok: true })
  })
  .post('/:username/roles', zValidator('json', addRoleSchema), coordinated, async (c) => {
    const { rolename, priority } = c.req.valid('json')
    c.set('activity', { action: 'Assign client role', target: c.req.param('username'), after: summary({ rolename, priority }) })
    await c.get('dynsec').addClientRole(c.req.param('username'), rolename, priority ?? -1)
    return c.json({ ok: true })
  })
  .delete('/:username/roles/:rolename', coordinated, async (c) => {
    c.set('activity', { action: 'Remove client role', target: c.req.param('username'), before: c.req.param('rolename') })
    await c.get('dynsec').removeClientRole(c.req.param('username'), c.req.param('rolename'))
    return c.json({ ok: true })
  })

const group_routes = new Hono<Env>()
  .use('*', auth)
  .get('/', async (c) => c.json(await c.get('dynsec').listGroups(true)))
  .post('/', zValidator('json', createGroupSchema), coordinated, async (c) => {
    c.set('activity', { action: 'Create group', target: c.req.valid('json').groupname })
    await c.get('dynsec').createGroup(c.req.valid('json') as Group)
    return c.json({ ok: true }, 201)
  })
  .get('/:groupname', async (c) => c.json(await c.get('dynsec').getGroup(c.req.param('groupname'))))
  .put('/:groupname', zValidator('json', modifyGroupSchema), coordinated, async (c) => {
    const { original, ...patch } = c.req.valid('json')
    const broker = c.get('dynsec')
    const groupname = c.req.param('groupname')
    c.set('activity', { action: 'Update group', target: groupname, before: summary(original), after: summary({ ...patch }) })
    await modifyChecked<Group>(
      () => broker.getGroup(groupname),
      patch,
      original,
      () => broker.modifyGroup({ ...patch, groupname }),
    )
    return c.json({ ok: true })
  })
  .delete('/:groupname', coordinated, async (c) => {
    c.set('activity', { action: 'Delete group', target: c.req.param('groupname') })
    await c.get('dynsec').deleteGroup(c.req.param('groupname'))
    return c.json({ ok: true })
  })
  .post('/:groupname/clients', zValidator('json', addGroupClientSchema), coordinated, async (c) => {
    const { username, priority } = c.req.valid('json')
    c.set('activity', { action: 'Add group member', target: c.req.param('groupname'), after: summary({ username, priority }) })
    await c.get('dynsec').addGroupClient(c.req.param('groupname'), username, priority ?? -1)
    return c.json({ ok: true })
  })
  .delete('/:groupname/clients/:username', coordinated, async (c) => {
    c.set('activity', { action: 'Remove group member', target: c.req.param('groupname'), before: c.req.param('username') })
    await c.get('dynsec').removeGroupClient(c.req.param('groupname'), c.req.param('username'))
    return c.json({ ok: true })
  })
  .post('/:groupname/roles', zValidator('json', addRoleSchema), coordinated, async (c) => {
    const { rolename, priority } = c.req.valid('json')
    c.set('activity', { action: 'Assign group role', target: c.req.param('groupname'), after: summary({ rolename, priority }) })
    await c.get('dynsec').addGroupRole(c.req.param('groupname'), rolename, priority ?? -1)
    return c.json({ ok: true })
  })
  .delete('/:groupname/roles/:rolename', coordinated, async (c) => {
    c.set('activity', { action: 'Remove group role', target: c.req.param('groupname'), before: c.req.param('rolename') })
    await c.get('dynsec').removeGroupRole(c.req.param('groupname'), c.req.param('rolename'))
    return c.json({ ok: true })
  })

const role_routes = new Hono<Env>()
  .use('*', auth)
  .get('/', async (c) => c.json(await c.get('dynsec').listRoles(true)))
  .post('/', zValidator('json', createRoleSchema), coordinated, async (c) => {
    c.set('activity', { action: 'Create role', target: c.req.valid('json').rolename })
    await c.get('dynsec').createRole(c.req.valid('json') as Role)
    return c.json({ ok: true }, 201)
  })
  .get('/:rolename', async (c) => c.json(await c.get('dynsec').getRole(c.req.param('rolename'))))
  .put('/:rolename', zValidator('json', modifyRoleSchema), coordinated, async (c) => {
    const { original, ...patch } = c.req.valid('json')
    const broker = c.get('dynsec')
    const rolename = c.req.param('rolename')
    c.set('activity', { action: 'Update role', target: rolename, before: summary(original), after: summary({ ...patch }) })
    await modifyChecked<Role>(
      () => broker.getRole(rolename),
      patch,
      original,
      () => broker.modifyRole({ ...patch, rolename }),
    )
    return c.json({ ok: true })
  })
  .delete('/:rolename', coordinated, async (c) => {
    c.set('activity', { action: 'Delete role', target: c.req.param('rolename') })
    await c.get('dynsec').deleteRole(c.req.param('rolename'))
    return c.json({ ok: true })
  })
  .post('/:rolename/acls', zValidator('json', aclSchema), coordinated, async (c) => {
    const name = c.req.param('rolename')
    const broker = c.get('dynsec')
    const acl = c.req.valid('json')
    c.set('activity', { action: 'Add ACL', target: c.req.param('rolename'), after: summary(acl) })
    await broker.addRoleAcl(name, acl)
    checkState(
      (await broker.getRole(name)).acls?.some((a) => a.acltype === acl.acltype && a.topic === acl.topic && a.priority === acl.priority && a.allow === acl.allow) ?? false,
      true,
    )
    return c.json({ ok: true })
  })
  .put('/:rolename/acls', zValidator('json', editAclSchema), coordinated, async (c) => {
    const { original, replacement } = c.req.valid('json')
    c.set('activity', { action: 'Edit ACL', target: c.req.param('rolename'), before: summary(original), after: summary(replacement) })
    await c.get('dynsec').editRoleAcl(c.req.param('rolename'), original, replacement)
    return c.json({ ok: true })
  })
  .delete('/:rolename/acls', zValidator('query', removeAclSchema), coordinated, async (c) => {
    const { acltype, topic, allow, priority } = c.req.valid('query')
    c.set('activity', { action: 'Remove ACL', target: c.req.param('rolename'), before: summary({ acltype, topic, allow, priority }) })
    const broker = c.get('dynsec')
    const name = c.req.param('rolename')
    const role = await broker.getRole(name)
    checkState(role.acls?.some((a) => a.topic === topic && a.acltype === acltype && a.allow === allow && a.priority === priority) ?? false)
    await broker.removeRoleAcl(name, acltype, topic)
    checkState(!(await broker.getRole(name)).acls?.some((a) => a.topic === topic && a.acltype === acltype), true)
    return c.json({ ok: true })
  })

const default_acl_routes = new Hono<Env>()
  .use('*', auth)
  .get('/', async (c) => c.json(await c.get('dynsec').getDefaultAclAccess()))
  .put('/', zValidator('json', defaultAclSchema), coordinated, async (c) => {
    const { original, acls } = c.req.valid('json')
    const broker = c.get('dynsec')
    c.set('activity', { action: 'Update default ACLs', target: 'Broker', before: summary(original), after: summary(acls) })
    const current = await broker.getDefaultAclAccess()
    checkState(acls.every((a) => original.some((o) => o.acltype === a.acltype && current.some((c) => c.acltype === o.acltype && c.allow === o.allow))))
    await broker.setDefaultAclAccess(acls)
    const saved = await broker.getDefaultAclAccess()
    checkState(
      acls.every((a) => saved.some((c) => c.acltype === a.acltype && c.allow === a.allow)),
      true,
    )
    return c.json({ ok: true })
  })

const access_routes = new Hono<Env>()
  .use('*', auth)
  .get('/effective', zValidator('query', permissionQuerySchema), coordinated, async (c) => {
    const query = c.req.valid('query')
    const broker = c.get('dynsec')
    const [client, groups, roles, defaults] = await Promise.all([broker.getClient(query.username), broker.listGroups(true), broker.listRoles(true), broker.getDefaultAclAccess()])
    return c.json(evaluatePermissions(query, { client, groups: groups.items, roles: roles.items, defaults }))
  })
  .get('/', zValidator('query', accessQuerySchema), async (c) => {
    const { topic } = c.req.valid('query')
    const roles = await c.get('dynsec').listRoles(true)
    return c.json(resolveAccess(topic, roles.items))
  })

const administration = new Hono<Env>().get('/audit', auth, coordinated, async (c) => {
  // Check current broker privileges before returning local history.
  await c.get('dynsec').listClients(false, 0, 0)
  return c.json(await history.list())
})

const api = new Hono<Env>()
  .route('/admin', administration)
  .get('/health', (c) => c.json({ status: 'ok' }))
  .route('/auth', auth_routes)
  .route('/clients', client_routes)
  .route('/groups', group_routes)
  .route('/roles', role_routes)
  .route('/default-acl', default_acl_routes)
  .route('/access', access_routes)

export const app = new Hono().route('/api', api)

app.onError((err, c) => {
  if (err instanceof PoolFullError) return c.json({ error: err.message }, 503)
  if (err instanceof DynsecConflictError) return c.json({ error: err.message }, 409)
  if (err instanceof DynsecTimeoutError) return c.json({ error: err.message }, 504)
  if (err instanceof DynsecProtocolError) return c.json({ error: err.message }, 502)
  if (err instanceof DynsecError) return c.json({ error: err.message }, 400)
  console.error(err)
  return c.json({ error: 'internal server error' }, 500)
})

export type AppType = typeof app
