import type { Session } from 'electron'
import { z } from 'zod'
import { runWorkspaceDataCommand, workspaceDataCommand } from './outline-workspace-data.ts'
import { readWorkspaceUpload, uploadWorkspaceAttachment } from './outline-workspace-attachments.ts'

export const outlineWorkspacesPath = '/api/knowledge-base/workspaces'

const workspace = z.object({ id: z.uuid(), name: z.string() })
const workspaces = z.object({ data: z.array(workspace) })
const selection = z.strictObject({ workspaceId: z.uuid() })
const organization = z.object({ id: z.string(), name: z.string(), teamId: z.uuid() })
const creation = z.strictObject({ organization: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u), name: z.string().trim().min(1).max(80) })
const memberAccess = z.strictObject({ id: z.uuid(), action: z.enum(['add', 'activate', 'suspend']) })
const members = z.object({ data: z.array(z.object({ id: z.uuid(), name: z.string(), role: z.string(),
  state: z.enum(['active', 'suspended', 'eligible']), manageable: z.boolean() })) })
const targetSession = z.object({ data: z.object({ teamId: z.uuid(), session: z.string().min(1), expiresAt: z.iso.datetime() }) })
const targetIdentity = z.object({ data: z.object({ team: workspace }) })
const responseHeaders = { 'cache-control': 'no-store' }
const status = (code: number): Response => new Response(null, { status: code, headers: responseHeaders })
const upstreamStatus = (reply: Response): Response =>
  status([400, 401, 403, 404, 409, 422, 429].includes(reply.status) ? reply.status : 502)
const methods = new Map([
  ['', 'GET'], ['/current', 'GET'], ['/organizations', 'GET'], ['/members', 'GET'],
  ['/create', 'POST'], ['/select', 'POST'], ['/renew', 'POST'], ['/end', 'POST'], ['/members/access', 'POST'],
  ['/data', 'POST'], ['/upload', 'POST'],
])

/** Process-local workspace state for the isolated M02 development backend. */
export class DesktopOutlineWorkspaceFixture {
  private active: { id: string; token: string; expiresAt: number } | undefined
  private pending: AbortController | undefined
  private dataLifetime = new AbortController()
  private ending = false

  constructor(private readonly outline: string, private readonly browser: () => Session, private readonly endLogin: () => Promise<void>) {}

  async handle(request: Request): Promise<Response> {
    const action = new URL(request.url).pathname.slice(outlineWorkspacesPath.length)
    const method = methods.get(action)
    if (!method) return status(404)
    if (request.method !== method) return status(405)
    const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
    if (method === 'POST' && mediaType !== (action === '/upload' ? 'multipart/form-data' : 'application/json')) return status(415)
    if (this.ending) return status(401)

    if (action === '/end') {
      this.ending = true
      this.active = undefined
      this.resetDataLifetime()
      this.pending?.abort()
      this.pending = undefined
      try { await this.endLogin(); return status(204) }
      catch { return status(502) }
      finally { this.ending = false }
    }

    if (action === '/data') {
      const input = workspaceDataCommand.safeParse(await request.json().catch(() => undefined))
      if (!input.success) return status(400)
      const active = this.active
      if (!active || this.ending) return status(401)
      if (active.id !== input.data.workspaceId) return status(409)
      if (active.expiresAt <= Date.now()) return status(410)
      const lifetime = this.dataLifetime.signal
      const signal = AbortSignal.any([request.signal, lifetime, AbortSignal.timeout(15000)])
      try { return await runWorkspaceDataCommand(this.browser(), this.outline, active.token, input.data, signal) }
      catch { return status(lifetime.aborted ? 409 : 502) }
    }

    if (action === '/upload') {
      const input = await readWorkspaceUpload(request)
      if (!input) return status(400)
      const active = this.active
      if (!active || this.ending) return status(401)
      if (active.id !== input.workspaceId) return status(409)
      if (active.expiresAt <= Date.now()) return status(410)
      const lifetime = this.dataLifetime.signal
      const signal = AbortSignal.any([request.signal, lifetime, AbortSignal.timeout(120000)])
      try { return await uploadWorkspaceAttachment(this.browser(), this.outline, active.token, input.documentId, input.file, signal) }
      catch { return status(lifetime.aborted ? 409 : 502) }
    }

    if (this.pending !== undefined) return status(409)
    const operation = new AbortController()
    this.pending = operation
    const signal = AbortSignal.any([request.signal, operation.signal, AbortSignal.timeout(10000)])
    try {
      const browser = this.browser()
      const post = (route: string, body: object, authHeaders: Record<string, string>, credentials: 'include' | 'omit') =>
        browser.fetch(new URL(`/api/${route}`, this.outline).href, {
          method: 'POST', headers: { 'content-type': 'application/json', ...authHeaders }, credentials,
          body: JSON.stringify(body), redirect: 'error', signal,
        })
      const identify = (token: string) => post('auth.info', {}, { authorization: `Bearer ${token}` }, 'omit')
      if (action === '/current') {
        const active = this.active
        if (active === undefined) return status(404)
        if (active.expiresAt <= Date.now()) return status(410)
        const identity = await identify(active.token)
        signal.throwIfAborted()
        if (active.expiresAt <= Date.now()) return status(410)
        if (!identity.ok) {
          if (identity.status === 401 || identity.status === 403) {
            this.active = undefined
            this.resetDataLifetime()
          }
          return upstreamStatus(identity)
        }
        const { data: { team } } = targetIdentity.parse(await identity.json())
        signal.throwIfAborted()
        return team.id === active.id ? Response.json({ data: team }, { headers: responseHeaders }) : status(502)
      }

      const csrf = (await browser.cookies.get({ url: this.outline, name: '__Host-csrfToken' }))[0]?.value
      signal.throwIfAborted()
      if (!csrf) return status(401)
      const sourceHeaders = { 'x-csrf-token': csrf }
      if (action === '/organizations' || action === '/create') {
        const create = action === '/create'
        const input = create ? creation.safeParse(await request.json().catch(() => undefined)) : undefined
        if (input && !input.success) return status(400)
        const reply = await post(create ? 'dshM02.workspaces.create' : 'dshM02.workspaces.organizations', input?.data ?? {}, sourceHeaders, 'include')
        if (!reply.ok) return upstreamStatus(reply)
        const result = (create ? z.object({ data: workspace }) : z.object({ data: z.array(organization) })).parse(await reply.json())
        signal.throwIfAborted()
        return Response.json(result, { headers: responseHeaders })
      }
      if (action === '/members' || action === '/members/access') {
        const active = this.active
        if (active === undefined) return status(404)
        if (action === '/members') {
          const reply = await post('dshM02.workspaces.members', { teamId: active.id }, sourceHeaders, 'include')
          if (!reply.ok) return upstreamStatus(reply)
          const result = members.parse(await reply.json())
          signal.throwIfAborted()
          return Response.json(result, { headers: responseHeaders })
        }
        const input = memberAccess.safeParse(await request.json().catch(() => undefined))
        if (!input.success) return status(400)
        const { id, action: change } = input.data
        if (change !== 'add' && active.expiresAt <= Date.now()) return status(410)
        const reply = change === 'add'
          ? await post('dshM02.workspaces.members.add', { teamId: active.id, userId: id }, sourceHeaders, 'include')
          : await post(change === 'activate' ? 'users.activate' : 'users.suspend', { id }, { authorization: `Bearer ${active.token}` }, 'omit')
        signal.throwIfAborted()
        return reply.ok ? status(204) : upstreamStatus(reply)
      }
      if (action === '') {
        const reply = await post('dshM02.workspaces.list', {}, sourceHeaders, 'include')
        if (!reply.ok) return upstreamStatus(reply)
        const data = workspaces.parse(await reply.json())
        signal.throwIfAborted()
        return Response.json(data, { headers: responseHeaders })
      }

      let workspaceId = this.active?.id
      if (action === '/select') {
        const input = selection.safeParse(await request.json().catch(() => undefined))
        if (!input.success) return status(400)
        workspaceId = input.data.workspaceId
      }
      if (workspaceId === undefined) return status(404)
      const reply = await post('dshM02.workspaces.switch', { teamId: workspaceId }, sourceHeaders, 'include')
      signal.throwIfAborted()
      if (!reply.ok) {
        if (action === '/renew' && (reply.status === 401 || reply.status === 403)) {
          this.active = undefined
          this.resetDataLifetime()
        }
        return upstreamStatus(reply)
      }
      const { data } = targetSession.parse(await reply.json())
      if (data.teamId !== workspaceId) return status(502)
      const identity = await identify(data.session)
      if (!identity.ok) return upstreamStatus(identity)
      const { data: { team } } = targetIdentity.parse(await identity.json())
      signal.throwIfAborted()
      const expiresAt = Date.parse(data.expiresAt)
      if (team.id !== workspaceId || !(expiresAt > Date.now())) return status(502)
      if (this.active?.id !== team.id) this.resetDataLifetime()
      this.active = { id: team.id, token: data.session, expiresAt }
      return Response.json({ data: team }, { headers: responseHeaders })
    } catch {
      return status(operation.signal.aborted ? 401 : 502)
    } finally {
      if (this.pending === operation) this.pending = undefined
    }
  }

  private resetDataLifetime(): void {
    this.dataLifetime.abort()
    this.dataLifetime = new AbortController()
  }
}
