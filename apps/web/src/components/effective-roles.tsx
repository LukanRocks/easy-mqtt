import { useQuery } from '@tanstack/react-query'
import type { Client, Group } from '@easy-mqtt/dynsec'
import { UserRound, UsersRound, X } from 'lucide-react'
import { groupsQuery } from '@/lib/queries'

function indexGroups({ items }: { items: Group[] }) {
  return new Map(items.map((group) => [group.groupname, group]))
}

export function useGroupIndex() {
  return useQuery({ ...groupsQuery, select: indexGroups })
}

interface Props {
  client: Client
  groups: Map<string, Group> | undefined
  failed: boolean
  onRemove?: (role: string) => void
}

export function EffectiveRoles({ client, groups, failed, onRemove }: Props) {
  const sources: { group?: string; roles: string[] }[] = []
  if (client.roles?.length) sources.push({ roles: client.roles.map((r) => r.rolename) })
  let incomplete = Boolean(failed && client.groups?.length)
  for (const { groupname } of client.groups ?? []) {
    const group = groups?.get(groupname)
    if (!group) incomplete = true
    if (group?.roles?.length) sources.push({ group: groupname, roles: group.roles.map((r) => r.rolename) })
  }
  return (
    <div className='flex flex-wrap items-center gap-2 whitespace-normal'>
      {sources.map(({ group, roles }) => {
        const direct = group === undefined
        const Icon = direct ? UserRound : UsersRound
        return (
          <div
            key={direct ? 'direct' : 'group:' + group}
            role='group'
            aria-label={direct ? 'Direct roles' : `Roles from group ${group}`}
            className='inline-flex max-w-full min-w-0 items-stretch overflow-hidden rounded-md border bg-background text-xs'
          >
            <span
              title={direct ? 'Direct roles' : `Inherited roles from group "${group}"`}
              className={`flex min-w-0 items-center gap-1.5 border-r px-2 py-1 font-medium ${direct ? 'bg-muted' : 'bg-sky-50 text-sky-900 dark:bg-sky-950 dark:text-sky-200'}`}
            >
              <Icon className='size-3.5 shrink-0' aria-hidden='true' />
              {!direct && <span className='wrap-anywhere'>{group}</span>}
            </span>
            <ul className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1'>
              {roles.map((name, index) => (
                <li key={name} className='inline-flex min-w-0 items-center gap-1 font-medium'>
                  {index > 0 && <span aria-hidden='true' className='mr-1 size-1 shrink-0 rounded-full bg-muted-foreground/50' />}
                  <span className='wrap-anywhere'>{name}</span>
                  {direct && onRemove && (
                    <button type='button' className='rounded-sm p-0.5 hover:bg-muted' onClick={() => onRemove(name)} aria-label={`Remove direct role ${name}`}>
                      <X className='size-3' />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )
      })}
      {incomplete ? (
        <span className='text-xs text-muted-foreground'>{!groups && !failed ? 'Loading inherited roles…' : 'Some inherited roles are unavailable.'}</span>
      ) : (
        !sources.length && <span className='text-sm text-muted-foreground'>No roles assigned.</span>
      )}
    </div>
  )
}
