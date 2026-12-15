import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { PageHeader } from '@/components/page-header'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

export function AuditPage() {
  const log = useQuery({ queryKey: ['audit'], queryFn: api.admin.audit, gcTime: 0, staleTime: 0, refetchOnMount: 'always' })
  const [search, setSearch] = useState('')
  const [outcome, setOutcome] = useState('all')
  const [limit, setLimit] = useState(50)
  const needle = search.trim().toLowerCase()
  const events = (log.data?.events ?? []).filter(
    (e) => (outcome === 'all' || (outcome === 'success') === e.status < 400) && [e.actor, e.action, e.target, e.before, e.after].some((v) => v?.toLowerCase().includes(needle)),
  )
  return (
    <>
      <PageHeader
        title='Activity log'
        description='Administrative actions submitted through Easy-MQTT, newest first. Times are local to this browser.'
        actions={
          <Button variant='outline' onClick={() => log.refetch()} disabled={log.isFetching}>
            <RefreshCw />
            Refresh
          </Button>
        }
      />
      <Card>
        <CardContent className='space-y-4 pt-6'>
          <div className='flex flex-wrap gap-2'>
            <Input
              aria-label='Search activity'
              className='min-w-48 flex-1'
              placeholder='Search administrators, actions or targets'
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setLimit(50)
              }}
            />
            <select
              aria-label='Outcome'
              className='h-9 rounded-md border bg-background px-2 text-sm'
              value={outcome}
              onChange={(e) => {
                setOutcome(e.target.value)
                setLimit(50)
              }}
            >
              <option value='all'>All outcomes</option>
              <option value='success'>Successful</option>
              <option value='failure'>Failed</option>
            </select>
          </div>
          {log.data?.unhealthy && (
            <p role='alert' className='text-destructive'>
              Recent activity could not be saved to disk. Check the server logs.
            </p>
          )}
          {log.isLoading ? (
            <Skeleton className='h-40' />
          ) : log.isError ? (
            <p role='alert'>Could not read the activity log. Refresh to retry.</p>
          ) : !events.length ? (
            <p className='py-6 text-center text-sm text-muted-foreground'>No matching activity.</p>
          ) : (
            <div className='divide-y'>
              {events.slice(0, limit).map((event, i) => (
                <details key={event.at + i} className='py-3 text-sm'>
                  <summary className='cursor-pointer list-none hover:bg-muted/50'>
                    <div className='grid items-center gap-2 lg:grid-cols-[11rem_1fr_1.2fr_1.2fr_auto]'>
                      <time className='text-xs text-muted-foreground' dateTime={event.at}>
                        {new Date(event.at).toLocaleString()}
                      </time>
                      <span className='break-all'>{event.actor}</span>
                      <span className='font-medium'>
                        {event.action}{' '}
                        <span aria-hidden='true' className='text-muted-foreground'>
                          +
                        </span>
                      </span>
                      <span className='font-mono text-xs break-all'>{event.target}</span>
                      <Badge className='w-fit' variant={event.status < 400 ? 'success' : 'destructive'}>
                        {event.status < 400 ? 'Success' : event.status === 409 ? 'Conflict' : 'Failed'} / {event.status}
                      </Badge>
                    </div>
                  </summary>
                  <div className='mt-3 space-y-2 rounded-md bg-muted p-3 break-all'>
                    <p>{event.at}</p>
                    {event.before && (
                      <p>
                        Previous <code>{event.before}</code>
                      </p>
                    )}
                    {event.after && (
                      <p>
                        Requested <code>{event.after}</code>
                      </p>
                    )}
                  </div>
                </details>
              ))}
            </div>
          )}
          {events.length > limit && (
            <Button variant='outline' onClick={() => setLimit((n) => n + 50)}>
              Show more ({events.length - limit} remaining)
            </Button>
          )}
        </CardContent>
      </Card>
    </>
  )
}
