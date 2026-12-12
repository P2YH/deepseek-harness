import type { Session } from 'electron'
import { z } from 'zod'
import { workspaceAttachment } from './outline-workspace-attachments.ts'

const scope = { workspaceId: z.uuid() }
const title = z.string().trim().min(1).max(200)
const collection = z.object({ id: z.uuid(), name: z.string() })
const document = z.object({ id: z.uuid(), title: z.string(), collectionId: z.uuid().nullable() })
type DocumentNode = { id: string; title: string; children: DocumentNode[] }
const documentNode: z.ZodType<DocumentNode> = z.lazy(() => z.object({ id: z.uuid(), title: z.string(), children: z.array(documentNode) }))

export const workspaceDataCommand = z.discriminatedUnion('action', [
  z.strictObject({ ...scope, action: z.literal('collections'), offset: z.number().int().nonnegative() }),
  z.strictObject({ ...scope, action: z.literal('createCollection'), name: title, private: z.boolean() }),
  z.strictObject({ ...scope, action: z.literal('tree'), collectionId: z.uuid() }),
  z.strictObject({ ...scope, action: z.literal('read'), id: z.uuid() }),
  z.strictObject({ ...scope, action: z.literal('collaboration'), id: z.uuid() }),
  z.strictObject({ ...scope, action: z.literal('attachments'), documentId: z.uuid(), offset: z.number().int().nonnegative() }),
  z.strictObject({ ...scope, action: z.literal('attachment'), documentId: z.uuid(), id: z.uuid() }),
  z.strictObject({ ...scope, action: z.literal('history'), documentId: z.uuid(), offset: z.number().int().nonnegative() }),
  z.strictObject({ ...scope, action: z.literal('revision'), documentId: z.uuid(), id: z.uuid() }),
  z.strictObject({ ...scope, action: z.literal('create'), collectionId: z.uuid(), title, parentDocumentId: z.uuid().nullable() }),
  z.strictObject({ ...scope, action: z.literal('move'), id: z.uuid(), collectionId: z.uuid(), parentDocumentId: z.uuid().nullable() }),
  z.strictObject({ ...scope, action: z.literal('search'), query: z.string().trim().min(1).max(250), offset: z.number().int().nonnegative() }),
])

const documentDetail = document.extend({ parentDocumentId: z.uuid().nullish(), data: z.record(z.string(), z.unknown()) })
const searchResult = z.object({ document, context: z.string().nullish() })
const pagination = z.object({ total: z.number().nonnegative() })
const revision = z.object({
  id: z.uuid(), documentId: z.uuid(), title: z.string(), name: z.string().nullish(), createdAt: z.iso.datetime(),
})

export async function runWorkspaceDataCommand(browser: Session, outline: string, token: string,
  command: z.infer<typeof workspaceDataCommand>, signal: AbortSignal): Promise<Response> {
  const headers = { 'cache-control': 'no-store' }
  const post = (route: string, body: object) => browser.fetch(new URL(`/api/${route}`, outline).href, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-api-version': '3' },
    credentials: 'omit', body: JSON.stringify(body), redirect: 'error', signal,
  })
  const read = async (reply: Response, schema: z.ZodType): Promise<Response> => {
    if (!reply.ok) return new Response(null, {
      status: [400, 401, 403, 404, 409, 422, 429].includes(reply.status) ? reply.status : 502, headers,
    })
    const value = schema.parse(await reply.json())
    signal.throwIfAborted()
    return Response.json(value, { headers })
  }
  switch (command.action) {
    case 'collections':
      return read(await post('collections.list', { limit: 30, offset: command.offset }), z.object({ data: z.array(collection), pagination }))
    case 'createCollection':
      return read(await post('collections.create', { name: command.name, permission: command.private ? null : 'read_write', sharing: false }), z.object({ data: collection }))
    case 'tree':
      return read(await post('collections.documents', { id: command.collectionId }), z.object({ data: z.array(documentNode) }))
    case 'read':
      return read(await post('documents.info', { id: command.id }), z.object({ data: z.object({ document: documentDetail }) }))
    case 'attachments':
      return read(await post('dshM02.attachments.list', { documentId: command.documentId, offset: command.offset }), z.object({ data: z.array(workspaceAttachment), pagination, canUpload: z.boolean() }))
    case 'attachment': {
      const reply = await post('dshM02.attachments.read', { documentId: command.documentId, id: command.id })
      signal.throwIfAborted()
      if (!reply.ok || !reply.body) return new Response(null, {
        status: [401, 403, 404].includes(reply.status) ? reply.status : 502, headers,
      })
      return new Response(reply.body, { headers: { ...headers, 'content-type': reply.headers.get('content-type') ?? 'application/octet-stream',
        'content-disposition': 'attachment', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox' } })
    }
    case 'history': {
      const limit = 30
      const reply = await post('revisions.list', { documentId: command.documentId, offset: command.offset, limit })
      if (!reply.ok) return read(reply, z.unknown())
      const { data } = z.object({ data: z.array(revision) }).parse(await reply.json())
      signal.throwIfAborted()
      const total = command.offset + data.length + Number(data.length === limit)
      return Response.json({ data, pagination: { total } }, { headers })
    }
    case 'revision':
      return read(await post('revisions.info', { id: command.id }), z.object({ data: revision.extend({ data: z.record(z.string(), z.unknown()) }) })
        .refine(result => result.data.documentId === command.documentId))
    case 'collaboration': {
      const reply = await post('dshM02.documents.collaboration', { id: command.id })
      const ticket = await read(reply, z.object({ data: z.object({ canEdit: z.boolean(), expiresAt: z.iso.datetime(), token: z.string(),
        schema: z.object({ nodes: z.record(z.string(), z.unknown()), marks: z.record(z.string(), z.unknown()) }) }) }))
      if (!ticket.ok) return ticket
      const { data } = await ticket.json() as { data: object }
      const endpoint = new URL('/collaboration', outline)
      endpoint.protocol = 'wss:'
      return Response.json({ data: { ...data, url: endpoint.href } }, { headers })
    }
    case 'create':
      return read(await post('documents.create', { collectionId: command.collectionId, title: command.title,
        parentDocumentId: command.parentDocumentId, publish: true }), z.object({ data: document }))
    case 'move':
      return read(await post('dshM02.documents.move', { id: command.id, collectionId: command.collectionId,
        parentDocumentId: command.parentDocumentId }), z.object({ data: z.object({ id: z.uuid() }) }))
    case 'search':
      return read(await post('documents.search', { query: command.query, offset: command.offset, limit: 25 }), z.object({ data: z.array(searchResult), pagination }))
  }
}
