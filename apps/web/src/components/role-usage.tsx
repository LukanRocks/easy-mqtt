import { useMemo } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { roleUsageIndex, type RoleUsage } from '@easy-mqtt/dynsec'
import { clientsQuery, groupsQuery } from '@/lib/queries'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'

const unused: RoleUsage = { direct: [], inherited: [], groups: [], affected: [] }
export function useRoleUsage() {
  const clients = useQuery({ ...clientsQuery, staleTime: 0 })
  const groups = useQuery({ ...groupsQuery, staleTime: 0 })
  const index = useMemo(() => {
    if (!clients.data || !groups.data) return
    const names = new Set(groups.data.items.map((g) => g.groupname))
    if (clients.data.items.some((c) => c.groups?.some((g) => !names.has(g.groupname)))) return
    return roleUsageIndex(clients.data.items, groups.data.items)
  }, [clients.data, groups.data])
  const loading = clients.isFetching || groups.isFetching
  const failed = clients.isError || groups.isError || (!loading && !index)
  return {
    get: (name: string) => (loading || failed || !index ? undefined : (index.get(name) ?? unused)),
    failed,
    retry: () => {
      clients.refetch()
      groups.refetch()
    },
  }
}
export function impact(usage?: RoleUsage) {
  if (!usage) return 'Usage data unavailable. Review assignments before continuing.'
  return `Affects ${usage.affected.length} unique clients. ${usage.direct.length} direct assignments and ${usage.groups.length} groups.`
}

export function UsageCard({ name, usage }: { name: string; usage: ReturnType<typeof useRoleUsage> }) {
  const data = usage.get(name)
  return (
    <Card>
      <CardHeader>
        <CardTitle className='text-base'>Role usage</CardTitle>
      </CardHeader>
      <CardContent className='space-y-4'>
        {usage.failed ? (
          <Button variant='outline' onClick={usage.retry}>
            Retry loading dependencies
          </Button>
        ) : !data ? (
          <p>Loading assignments...</p>
        ) : (
          <>
            <p className='text-sm text-muted-foreground'>{impact(data)} Clients with multiple assignments count once in the total.</p>
            <div className='grid gap-4 sm:grid-cols-3'>
              {(['direct', 'groups', 'inherited'] as const).map((key) => (
                <section key={key} className='rounded-md border p-3'>
                  <h3 className='text-sm font-medium'>
                    {{ direct: 'Direct clients', groups: 'Groups', inherited: 'Inherited clients' }[key]} ({data[key].length})
                  </h3>
                  <ul className='mt-2 max-h-48 space-y-2 overflow-auto text-sm'>
                    {!data[key].length && <li className='text-muted-foreground'>None</li>}
                    {data[key].map((value) => (
                      <li className='flex flex-wrap justify-between gap-2 break-all' key={value}>
                        {key === 'groups' ? (
                          <Link className='hover:underline' to='/groups/$groupname' params={{ groupname: value }}>
                            {value}
                          </Link>
                        ) : (
                          <>
                            <Link className='hover:underline' to='/clients/$username' params={{ username: value }}>
                              {value}
                            </Link>
                            <Link className='text-xs text-muted-foreground hover:underline' to='/access' search={{ client: value }}>
                              Check access
                            </Link>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
