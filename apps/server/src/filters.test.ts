import { it, expect } from 'vitest'
import { resolveAccess } from '@easy-mqtt/dynsec'
import { editAclSchema } from './validators.js'
const acl = { acltype: 'subscribeLiteral', topic: 'sensors/+', priority: 0, allow: true } as const
it.each(['a/#/b', 'a+', 'foo/#x', 'x'.repeat(65536)])('rejects invalid new filters while allowing repairs', (topic) => {
  const invalid = { ...acl, topic }
  expect(editAclSchema.safeParse({ original: acl, replacement: invalid }).success).toBe(false)
  expect(editAclSchema.safeParse({ original: invalid, replacement: acl }).success).toBe(true)
})
it('distinguishes literal subscriptions and deduplicates matching patterns', () => {
  const pattern = { ...acl, acltype: 'subscribePattern' } as const
  const roles = [{ rolename: 'test', acls: [acl, pattern, { ...pattern, topic: '#' }] }]
  expect(resolveAccess('sensors/value', roles)[0]?.access).toEqual(['subscribePattern'])
})
