import type { Session } from 'electron'
import { z } from 'zod'

export const maxWorkspaceAttachmentSize = 25 * 1024 * 1024
export const workspaceAttachment = z.object({ id: z.uuid(), name: z.string(), contentType: z.string(), size: z.number().nonnegative() })
const uploadFields = z.object({ workspaceId: z.uuid(), documentId: z.uuid() })
const preparedUpload = z.object({ data: z.object({ mode: z.literal('post'), uploadUrl: z.string(),
  form: z.record(z.string(), z.string()), attachment: workspaceAttachment.extend({ size: z.coerce.number().nonnegative() }) }) })
const headers = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }

export async function readWorkspaceUpload(request: Request) {
  const length = Number(request.headers.get('content-length'))
  if (length > maxWorkspaceAttachmentSize + 64 * 1024) return undefined
  const form = await request.formData().catch(() => undefined)
  if (!form) return undefined
  const fields = uploadFields.safeParse({ workspaceId: form.get('workspaceId'), documentId: form.get('documentId') })
  const file = form.get('file')
  if (!fields.success || !(file instanceof File) || file.size < 1 || file.size > maxWorkspaceAttachmentSize
    || !file.name.trim()) return undefined
  return { ...fields.data, file }
}

export async function uploadWorkspaceAttachment(
  browser: Session, origin: string, token: string, documentId: string, file: File, signal: AbortSignal,
) {
  const authorization = `Bearer ${token}`
  const request = (url: string, body: BodyInit, requestHeaders: Record<string, string>, requestSignal = signal) => browser.fetch(url, {
    method: 'POST', body, headers: { authorization, ...requestHeaders }, credentials: 'omit', redirect: 'error', signal: requestSignal,
  })
  const contentType = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/iu.test(file.type) ? file.type : 'application/octet-stream'
  const prepared = await request(new URL('/api/attachments.create', origin).href,
    JSON.stringify({ documentId, name: file.name, size: file.size, contentType }), { 'content-type': 'application/json' })
  if (!prepared.ok) return new Response(null, { status: prepared.status, headers })
  const { data } = preparedUpload.parse(await prepared.json())
  try {
    const url = new URL(data.uploadUrl, origin)
    if (url.origin !== new URL(origin).origin || url.pathname !== '/api/files.create' || url.username || url.password || url.search || url.hash) {
      throw new Error('Unexpected local upload endpoint')
    }
    const form = new FormData()
    for (const [key, value] of Object.entries(data.form)) form.append(key, value)
    form.append('file', file, file.name)
    const uploaded = await request(url.href, form, {})
    if (!uploaded.ok) throw new Error('Outline did not store the attachment')
    signal.throwIfAborted()
    return Response.json({ data: data.attachment }, { headers })
  } catch (error) {
    await request(new URL('/api/attachments.delete', origin).href, JSON.stringify({ id: data.attachment.id }),
      { 'content-type': 'application/json' }, AbortSignal.timeout(2500)).catch(() => undefined)
    throw error
  }
}
