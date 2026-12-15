import { z } from 'zod'
import { defaultAclsSchema, existingAclSchema, aclSchema, rolePrioritySchema } from '@easy-mqtt/dynsec'

export const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
})

const resourceName = z
  .string()
  .min(1)
  .refine((name) => name !== '.' && name !== '..' && !name.includes('\0'), 'Invalid resource name')
const priority = z.number().int().optional()

export const createClientSchema = z.object({
  username: resourceName,
  password: z.string().min(1).optional(),
  clientid: z.string().optional(),
  // Clients intentionally have no display name (textname) — the username is the
  // identity and the description explains what the client is.
  textdescription: z.string().optional(),
  disabled: z.boolean().optional(),
  roles: z.array(rolePrioritySchema).optional(),
  groups: z.array(z.object({ groupname: z.string(), priority: z.number().int().default(-1) })).optional(),
})

const clientPatch = createClientSchema.omit({ username: true }).partial()
export const modifyClientSchema = clientPatch.extend({ original: clientPatch.omit({ password: true }).optional() })

export const passwordSchema = z.object({ password: z.string().min(1) })

export const addRoleSchema = z.object({ rolename: z.string().min(1), priority })

export const createGroupSchema = z.object({
  groupname: resourceName,
  // Groups have no display name (textname) — the group name is the identity and
  // the description explains its purpose. Mirrors the clients decision.
  textdescription: z.string().optional(),
  roles: z.array(rolePrioritySchema).optional(),
  clients: z.array(z.object({ username: z.string(), priority: z.number().int().optional() })).optional(),
})

const groupPatch = createGroupSchema.omit({ groupname: true }).partial()
export const modifyGroupSchema = groupPatch.extend({ original: groupPatch.optional() })

export const addGroupClientSchema = z.object({ username: z.string().min(1), priority })

export const createRoleSchema = z.object({
  rolename: resourceName,
  // Roles have no display name (textname) — the role name is the identity and
  // the description explains its purpose. Mirrors the clients/groups decision.
  textdescription: z.string().optional(),
  acls: z.array(aclSchema).optional(),
})

const rolePatch = createRoleSchema.omit({ rolename: true }).partial()
export const modifyRoleSchema = rolePatch.extend({ original: rolePatch.extend({ acls: z.array(existingAclSchema).optional() }).optional() })
export { aclSchema }
export const removeAclSchema = existingAclSchema.pick({ acltype: true, topic: true }).extend({
  priority: z
    .string()
    .regex(/^-?\d+$/)
    .transform(Number),
  allow: z.enum(['true', 'false']).transform((v) => v === 'true'),
})

export const defaultAclSchema = z.object({ acls: defaultAclsSchema, original: defaultAclsSchema })
export const editAclSchema = z.object({ original: existingAclSchema, replacement: aclSchema })

export const accessQuerySchema = z.object({ topic: z.string().min(1) })
