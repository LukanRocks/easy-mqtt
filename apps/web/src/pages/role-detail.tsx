import { topicFilterSchema } from '@easy-mqtt/dynsec'
import { useDescription } from '@/lib/use-description'
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { aclTypeSchema, type Acl, type AclType } from '@easy-mqtt/dynsec'
import { useRoleUsage, UsageCard, impact } from '@/components/role-usage'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { PageHeader } from '@/components/page-header'
import { api, ApiError } from '@/lib/api'
import { queryKeys, roleQuery } from '@/lib/queries'

function fail(e: unknown, fallback: string) {
  toast.error(e instanceof ApiError ? e.message : fallback)
}

export function RoleDetailPage({ rolename }: { rolename: string }) {
  const usage = useRoleUsage()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { data: role, isLoading, isError } = useQuery(roleQuery(rolename))

  const { textdescription, setTextdescription, originalDescription, resetDescription } = useDescription(role?.textdescription)

  const [editor, setEditor] = useState<{ original?: Acl } | null>(null)

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['access'] })
    queryClient.invalidateQueries({ queryKey: queryKeys.roles })
  }

  const saveDetails = useMutation({
    mutationFn: () => api.roles.update(rolename, { textdescription, original: { textdescription: originalDescription } }),
    onSuccess: () => {
      queryClient.setQueryData(roleQuery(rolename).queryKey, (old) => (old ? { ...old, textdescription } : old))
      resetDescription()
      refresh()
      toast.success('Details saved')
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409)
        toast.error(e.message, {
          action: {
            label: 'Reload',
            onClick: () => {
              resetDescription()
              refresh()
            },
          },
        })
      else fail(e, 'Save failed')
    },
  })

  const removeAcl = useMutation({
    mutationFn: (acl: Acl) => api.roles.removeAcl(rolename, acl),
    onSuccess: () => {
      refresh()
      toast.success('ACL removed')
    },
    onError: (e) => {
      refresh()
      fail(e, 'Failed to remove ACL')
    },
  })

  if (isError) {
    return (
      <div className='space-y-4'>
        <Button variant='ghost' onClick={() => navigate({ to: '/roles' })}>
          <ArrowLeft className='size-4' /> Back to roles
        </Button>
        <p className='text-sm text-muted-foreground'>Role “{rolename}” not found.</p>
      </div>
    )
  }

  const acls = [...(role?.acls ?? [])].sort((a, b) => (b.priority ?? -1) - (a.priority ?? -1))

  return (
    <>
      <Button variant='ghost' className='w-fit' onClick={() => navigate({ to: '/roles' })}>
        <ArrowLeft className='size-4' /> Back to roles
      </Button>

      <PageHeader
        title={rolename}
        description='Role details and access-control list.'
        actions={
          <ConfirmDialog
            trigger={
              <Button variant='destructive'>
                <Trash2 className='size-4' /> Delete
              </Button>
            }
            title={`Delete role “${rolename}”?`}
            description={impact(usage.get(rolename))}
            confirmLabel='Delete'
            onConfirm={async () => {
              try {
                await api.roles.remove(rolename)
                queryClient.invalidateQueries({ queryKey: queryKeys.roles })
                queryClient.invalidateQueries({ queryKey: queryKeys.clients })
                queryClient.invalidateQueries({ queryKey: queryKeys.groups })
                queryClient.invalidateQueries({ queryKey: ['access'] })
                toast.success('Role deleted')
                navigate({ to: '/roles' })
              } catch (e) {
                fail(e, 'Delete failed')
              }
            }}
          />
        }
      />

      {isLoading ? (
        <Skeleton className='h-64 w-full' />
      ) : (
        <div className='space-y-6'>
          <Card>
            <CardHeader>
              <CardTitle className='text-base'>Details</CardTitle>
            </CardHeader>
            <CardContent className='space-y-4'>
              <div className='space-y-2'>
                <Label htmlFor='desc'>Description</Label>
                <Input id='desc' disabled={saveDetails.isPending} value={textdescription} onChange={(e) => setTextdescription(e.target.value)} />
              </div>
              <Button onClick={() => saveDetails.mutate()} disabled={saveDetails.isPending}>
                {saveDetails.isPending ? 'Saving…' : 'Save details'}
              </Button>
            </CardContent>
          </Card>

          <UsageCard name={rolename} usage={usage} />
          <Card>
            <CardHeader>
              <CardTitle className='text-base'>Access-control list</CardTitle>
            </CardHeader>
            <CardContent className='space-y-6'>
              <div className='rounded-lg border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Type</TableHead>
                      <TableHead>Topic filter</TableHead>
                      <TableHead>Priority</TableHead>
                      <TableHead>Effect</TableHead>
                      <TableHead className='text-right'>
                        <span className='sr-only'>Actions</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {acls.length ? (
                      acls.map((acl) => (
                        <TableRow key={`${acl.acltype}:${acl.topic}`}>
                          <TableCell className='font-mono text-xs'>{acl.acltype}</TableCell>
                          <TableCell className='font-mono text-xs'>{acl.topic}</TableCell>
                          <TableCell className='tabular-nums'>{acl.priority}</TableCell>
                          <TableCell>
                            <Badge variant={acl.allow ? 'success' : 'destructive'}>{acl.allow ? 'Allow' : 'Deny'}</Badge>
                          </TableCell>
                          <TableCell className='text-right'>
                            <Button
                              variant='ghost'
                              size='icon'
                              title='Edit ACL'
                              aria-label={`Edit ${acl.acltype} ${acl.topic}`}
                              disabled={removeAcl.isPending}
                              onClick={() => setEditor({ original: acl })}
                            >
                              <Pencil className='size-4' />
                            </Button>
                            <ConfirmDialog
                              title='Remove this ACL?'
                              description={acl.acltype + ' ' + acl.topic + '. ' + impact(usage.get(rolename))}
                              confirmLabel='Remove ACL'
                              onConfirm={() => removeAcl.mutate(acl)}
                              trigger={
                                <Button variant='ghost' size='icon' title='Remove ACL' disabled={removeAcl.isPending}>
                                  <Trash2 className='size-4 text-destructive' />
                                </Button>
                              }
                            />
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell colSpan={5} className='h-20 text-center text-sm text-muted-foreground'>
                          No ACLs — this role grants no access.
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>

              <Button variant='outline' disabled={removeAcl.isPending} onClick={() => setEditor({})}>
                <Plus className='size-4' />
                Add ACL
              </Button>
              {editor && <AclEditor warning={impact(usage.get(rolename))} rolename={rolename} original={editor.original} close={() => setEditor(null)} refresh={refresh} />}
            </CardContent>
          </Card>
        </div>
      )}
    </>
  )
}

function AclEditor({ warning, rolename, original, close, refresh }: { warning: string; rolename: string; original?: Acl; close: () => void; refresh: () => void }) {
  const [acltype, setAcltype] = useState<AclType>(original?.acltype ?? 'subscribePattern')
  const [topic, setTopic] = useState(original?.topic ?? '')
  const [priority, setPriority] = useState(String(original?.priority ?? -1))
  const [allow, setAllow] = useState(original?.allow ?? true)
  const filter = topicFilterSchema.safeParse(topic)
  const save = useMutation({
    mutationFn: (acl: Acl) => (original ? api.roles.editAcl(rolename, original, acl) : api.roles.addAcl(rolename, acl)),
    onSuccess: () => {
      close()
      toast.success(original ? 'ACL updated' : 'ACL added')
    },
    onSettled: refresh,
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{original ? 'Edit ACL' : 'Add ACL'}</DialogTitle>
          <DialogDescription>
            Set access for the role {rolename}. {warning}
          </DialogDescription>
        </DialogHeader>
        <form
          className='space-y-4'
          onSubmit={(e) => {
            e.preventDefault()
            if (filter.success && !save.isPending) save.mutate({ acltype, topic, priority: Number(priority), allow })
          }}
        >
          <fieldset className='space-y-4' disabled={save.isPending}>
            <div className='space-y-2'>
              <Label htmlFor='acl-type'>Type</Label>
              <Select value={acltype} onValueChange={(v) => setAcltype(v as AclType)}>
                <SelectTrigger id='acl-type'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {aclTypeSchema.options.map((t) => (
                    <SelectItem key={t} value={t} className='font-mono text-xs'>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='space-y-2'>
              <Label htmlFor='acl-topic'>Topic filter</Label>
              {topic && !filter.success && (
                <p role='alert' className='text-sm text-destructive'>
                  {filter.error.issues[0]?.message}
                </p>
              )}
              <Input id='acl-topic' required value={topic} onChange={(e) => setTopic(e.target.value)} placeholder='sensors/#' className='font-mono' />
            </div>
            <div className='space-y-2'>
              <Label htmlFor='acl-prio'>Priority</Label>
              <Input id='acl-prio' type='number' min={-2147483648} max={2147483647} required value={priority} onChange={(e) => setPriority(e.target.value)} className='w-24' />
            </div>
            <div className='space-y-2'>
              <Label htmlFor='acl-allow'>Allow</Label>
              <div className='flex h-9 items-center'>
                <Switch id='acl-allow' checked={allow} onCheckedChange={setAllow} />
              </div>
            </div>
          </fieldset>
          {save.isError && (
            <p role='alert' className='text-sm text-destructive'>
              {save.error instanceof ApiError ? save.error.message : 'Failed to save ACL'}
              {save.error instanceof ApiError && save.error.status === 409 && (
                <Button
                  type='button'
                  variant='outline'
                  onClick={() => {
                    refresh()
                    close()
                  }}
                >
                  Reload role
                </Button>
              )}
            </p>
          )}
          <DialogFooter>
            <Button type='button' variant='outline' disabled={save.isPending} onClick={close}>
              Cancel
            </Button>
            <Button type='submit' disabled={!filter.success || !priority || save.isPending}>
              {save.isPending ? 'Saving...' : original ? 'Save changes' : 'Add ACL'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
