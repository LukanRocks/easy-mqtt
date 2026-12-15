import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { DefaultAcl } from '@easy-mqtt/dynsec'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { PageHeader } from '@/components/page-header'
import { api, ApiError } from '@/lib/api'
import { defaultAclQuery, queryKeys } from '@/lib/queries'

const labels: Record<DefaultAcl['acltype'], string> = {
  publishClientSend: 'Publish messages',
  publishClientReceive: 'Receive messages',
  subscribe: 'Subscribe',
  unsubscribe: 'Unsubscribe',
}

export function DefaultAclPage() {
  const queryClient = useQueryClient()
  const defaults = useQuery({ ...defaultAclQuery, staleTime: 0 })
  const [changes, setChanges] = useState<Partial<Record<DefaultAcl['acltype'], boolean>>>({})
  const updates = (defaults.data ?? []).flatMap(({ acltype, allow }) => {
    const next = changes[acltype]
    return next === undefined || next === allow ? [] : [{ acltype, allow: next }]
  })
  const save = useMutation({
    mutationFn: api.defaultAcl.set,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.defaultAcl })
      setChanges({})
      toast.success('Default ACLs saved')
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : 'Could not save default ACLs'),
  })
  return (
    <>
      <PageHeader title='Default ACLs' description='These broker-wide defaults apply when no role ACL matches a request.' />
      {defaults.isError ? (
        <div role='alert'>
          Could not load default ACLs.{' '}
          <Button variant='outline' onClick={() => defaults.refetch()}>
            Retry
          </Button>
        </div>
      ) : !defaults.data ? (
        <Skeleton className='h-64 w-full' />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className='text-base'>Default access</CardTitle>
          </CardHeader>
          <CardContent>
            <div className='divide-y'>
              {defaults.data.map(({ acltype, allow }) => {
                const checked = changes[acltype] ?? allow
                return (
                  <div key={acltype} className='flex items-center justify-between gap-2 py-4'>
                    <Label htmlFor={acltype} className='grid gap-1'>
                      {labels[acltype]}
                      <span className='font-mono text-xs text-muted-foreground'>{acltype}</span>
                    </Label>
                    <div className='flex items-center gap-3 text-sm'>
                      {checked ? 'Allow' : 'Deny'}
                      <Switch id={acltype} disabled={save.isPending} checked={checked} onCheckedChange={(value) => setChanges((prev) => ({ ...prev, [acltype]: value }))} />
                    </div>
                  </div>
                )
              })}
            </div>
            {save.error instanceof ApiError && save.error.status === 409 && (
              <Button
                variant='outline'
                onClick={() => {
                  save.reset()
                  setChanges({})
                  defaults.refetch()
                }}
              >
                Reload defaults
              </Button>
            )}
            <div className='mt-4 flex gap-2'>
              <Button disabled={!updates.length || save.isPending || defaults.isFetching} onClick={() => save.mutate({ acls: updates, original: defaults.data ?? [] })}>
                {save.isPending ? 'Saving...' : 'Save changes'}
              </Button>
              <Button variant='outline' disabled={!updates.length || save.isPending} onClick={() => setChanges({})}>
                Reset
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </>
  )
}
