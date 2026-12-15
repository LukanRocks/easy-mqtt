import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { PageHeader } from '@/components/page-header'
import { api } from '@/lib/api'
import { permissionQuerySchema, type PermissionQuery } from '@easy-mqtt/dynsec'
import { Label } from '@/components/ui/label'
import { clientsQuery, queryKeys } from '@/lib/queries'

function RoleLookup() {
  const [input, setInput] = useState('')
  const [topic, setTopic] = useState('')

  const { data, isFetching, isError, error } = useQuery({
    queryKey: queryKeys.access(topic),
    queryFn: () => api.access.check(topic),
    enabled: topic.length > 0,
  })

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className='text-base'>Topic lookup</CardTitle>
          <CardDescription>Allow rules only. This lookup ignores deny rules, group membership and broker defaults.</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className='flex gap-2'
            onSubmit={(e) => {
              e.preventDefault()
              setTopic(input)
            }}
          >
            <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder='sensors/livingroom/temperature' className='font-mono' />
            <Button type='submit' disabled={!input}>
              <Search className='size-4' /> Check
            </Button>
          </form>
        </CardContent>
      </Card>

      {topic && (
        <Card>
          <CardHeader>
            <CardTitle className='text-base'>
              Roles with matching allow rules for <span className='font-mono'>{topic}</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {isFetching ? (
              <Skeleton className='h-20 w-full' />
            ) : isError ? (
              <p className='text-sm text-destructive'>{error instanceof Error ? error.message : 'Lookup failed'}</p>
            ) : data && data.length > 0 ? (
              <div className='space-y-4'>
                {data.map((role) => (
                  <div key={role.rolename} className='rounded-lg border p-4'>
                    <div className='mb-2 flex items-center gap-2'>
                      <span className='font-medium'>{role.rolename}</span>
                      {role.textname && <span className='text-sm text-muted-foreground'>({role.textname})</span>}
                    </div>
                    <div className='flex flex-wrap gap-1'>
                      {role.access.map((a) => (
                        <Badge key={a} variant='secondary' className='font-mono text-xs'>
                          {a}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className='text-sm text-muted-foreground'>No matching allow rules.</p>
            )}
          </CardContent>
        </Card>
      )}
    </>
  )
}

const operations = {
  all: 'All operations',
  publishClientSend: 'Publish',
  publishClientReceive: 'Receive',
  subscribe: 'Subscribe',
  unsubscribe: 'Unsubscribe',
}
const selectStyle = 'h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm'
export function AccessPage({ initialClient }: { initialClient?: string }) {
  const clients = useQuery(clientsQuery)
  const [username, setUsername] = useState(initialClient ?? '')
  const [topic, setTopic] = useState('')
  const [clientid, setClientid] = useState('')
  const [version, setVersion] = useState<PermissionQuery['version']>('2.1')
  const [operation, setOperation] = useState<PermissionQuery['operation']>('all')
  const [lookup, setLookup] = useState(false)
  const check = useMutation({ mutationFn: api.access.effective })
  const selected = clients.data?.items.find((c) => c.username === username)
  const input = permissionQuerySchema.safeParse({ username, topic, operation, version, clientid: selected?.clientid || clientid || undefined })
  return (
    <>
      <PageHeader title='Access' description='Check client permissions against the current Dynamic Security configuration.' />
      <div className='flex gap-2'>
        <Button variant={lookup ? 'outline' : 'default'} onClick={() => setLookup(false)}>
          Client permissions
        </Button>
        <Button variant={lookup ? 'default' : 'outline'} onClick={() => setLookup(true)}>
          Role lookup
        </Button>
      </div>
      {lookup ? (
        <RoleLookup />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className='text-base'>Effective permissions</CardTitle>
              <CardDescription>
                Select your Mosquitto version. Version 2.1 expands %u and %c in pattern rules. Results assume Dynamic Security is the only authorization plugin.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onChange={() => check.reset()}
                onSubmit={(e) => {
                  e.preventDefault()
                  if (input.success) check.mutate(input.data)
                }}
              >
                <fieldset disabled={check.isPending} className='grid gap-4 sm:grid-cols-2'>
                  <div className='grid gap-2'>
                    <Label htmlFor='account'>Client</Label>
                    <select
                      id='account'
                      required
                      className={selectStyle}
                      value={username}
                      onChange={(e) => {
                        setUsername(e.target.value)
                        setClientid('')
                      }}
                    >
                      <option value=''>Select a client</option>
                      {clients.data?.items.map((c) => (
                        <option key={c.username} value={c.username}>
                          {c.username}
                          {c.disabled ? ' (disabled)' : ''}
                        </option>
                      ))}
                    </select>
                    {clients.isError && (
                      <Button type='button' variant='outline' onClick={() => clients.refetch()}>
                        Retry loading clients
                      </Button>
                    )}
                  </div>
                  <div className='grid gap-2'>
                    <Label htmlFor='runtime'>MQTT client ID</Label>
                    <Input
                      id='runtime'
                      readOnly={!!selected?.clientid}
                      value={selected?.clientid || clientid}
                      placeholder='Optional, used for %c'
                      onChange={(e) => setClientid(e.target.value)}
                    />
                  </div>
                  <div className='grid gap-2'>
                    <Label htmlFor='operation'>Operation</Label>
                    <select className={selectStyle} id='operation' value={operation} onChange={(e) => setOperation(e.target.value as PermissionQuery['operation'])}>
                      {Object.entries(operations).map(([v, label]) => (
                        <option value={v} key={v}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className='grid gap-2'>
                    <Label htmlFor='version'>Mosquitto version</Label>
                    <select className={selectStyle} id='version' value={version} onChange={(e) => setVersion(e.target.value as PermissionQuery['version'])}>
                      <option>2.1</option>
                      <option>2.0</option>
                    </select>
                  </div>
                  <div className='grid gap-2 sm:col-span-2'>
                    <Label htmlFor='permission-topic'>Topic or subscription filter</Label>
                    <div className='flex gap-2'>
                      <Input
                        id='permission-topic'
                        value={topic}
                        onChange={(e) => setTopic(e.target.value)}
                        placeholder='home/livingroom/temperature'
                        className='font-mono'
                        required
                      />
                      <Button type='submit' disabled={!input.success}>
                        {check.isPending ? 'Checking...' : 'Check'}
                      </Button>
                    </div>
                    {!input.success && topic && username && (
                      <p role='alert' className='text-sm text-destructive'>
                        {input.error.issues[0]?.message}
                      </p>
                    )}
                  </div>
                </fieldset>
              </form>
              {check.isError && (
                <p className='mt-3 text-sm text-destructive' role='alert'>
                  {check.error.message}
                </p>
              )}
            </CardContent>
          </Card>
          {check.data && (
            <Card aria-live='polite'>
              <CardHeader>
                <CardTitle className='text-base'>Results for {check.variables.username}</CardTitle>
                <CardDescription className='font-mono break-all'>{check.variables.topic}</CardDescription>
              </CardHeader>
              <CardContent className='divide-y'>
                {check.data.map(({ operation, allow, reason, source, acl, checked }) => (
                  <details key={operation} className='py-3'>
                    <summary className='cursor-pointer text-sm'>
                      <span className='inline-flex w-28 font-medium'>{operations[operation]}</span>
                      <Badge variant={allow === null ? 'secondary' : allow ? 'success' : 'destructive'}>{allow === null ? 'Undetermined' : allow ? 'Allow' : 'Deny'}</Badge>
                      <span className='ml-3 text-muted-foreground'>{source ? source.role.rolename + (source.group ? ' via ' + source.group.groupname : ' (direct)') : reason}</span>
                      {acl && <code className='ml-3 break-all'>{acl.topic}</code>}
                    </summary>
                    <div className='mt-3 space-y-1 rounded-md bg-muted p-3 text-sm'>
                      <p>{reason}</p>
                      {!!checked?.length && (
                        <div>
                          <h3 className='font-medium'>Roles checked in order</h3>
                          <ol className='list-inside list-decimal'>
                            {checked.map((step, i) => (
                              <li key={i}>
                                <Link className='underline' to='/roles/$rolename' params={{ rolename: step.role.rolename }}>
                                  {step.role.rolename}
                                </Link>{' '}
                                (priority {step.role.priority})
                                {step.group ? (
                                  <>
                                    {' '}
                                    via{' '}
                                    <Link className='underline' to='/groups/$groupname' params={{ groupname: step.group.groupname }}>
                                      {step.group.groupname}
                                    </Link>{' '}
                                    (priority {step.group.priority})
                                  </>
                                ) : (
                                  ' directly assigned'
                                )}
                                {i === checked.length - 1 && source ? (allow === null ? ' - unresolved' : ' - matched') : ' - no match'}
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                      {source?.group && (
                        <p>
                          Group {source.group.groupname} (priority {source.group.priority})
                        </p>
                      )}
                      {source && (
                        <p>
                          Role {source.role.rolename} (priority {source.role.priority})
                        </p>
                      )}
                      {acl && (
                        <p>
                          {acl.acltype} (priority {acl.priority})
                        </p>
                      )}
                      <p className='text-muted-foreground'>
                        Direct roles are checked first, followed by groups. Higher priorities run first. Within a role, literal subscriptions precede patterns.
                      </p>
                    </div>
                  </details>
                ))}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </>
  )
}
