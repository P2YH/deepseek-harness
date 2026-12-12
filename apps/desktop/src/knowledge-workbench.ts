import { session } from 'electron'
import { spawn } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import type { OutlineSignInResult } from './welcome-api.ts'

const signInResult = z.object({ data: z.object({ token: z.string().regex(/^[a-f0-9]{64}$/u) }) })
const noStore = { 'cache-control': 'no-store' }
const localSettings = z.object({ databaseFile: z.string().min(1), tlsDirectory: z.string().min(1), databaseSchema: z.string().optional() })
const localSession = z.object({ origin: z.url(), token: signInResult.shape.data.shape.token,
  fingerprint: z.string().regex(/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/u) })
/** The loopback knowledge service API forwarded by the development desktop. */
export const knowledgeWorkbenchPath = '/api/knowledge-base/spaces'

export class DesktopKnowledgeWorkbench {
  readonly origin: string
  private token: string | undefined

  constructor(origin: string) {
    if (!/^https:\/\/127\.0\.0\.1:\d{2,5}$/u.test(origin)) throw new Error('Expected a loopback HTTPS knowledge service')
    this.origin = new URL(origin).origin
  }

  static async openInstalledPreview(directory: string) {
    const config = localSettings.parse(JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8')))
    const child = spawn(process.execPath, [join(directory, 'dist', 'src', 'installed-preview.mjs'), config.databaseFile, config.tlsDirectory,
      ...(config.databaseSchema ? [config.databaseSchema] : [])], {
      env: { ...process.env, DATABASE_URL: undefined, NODE_OPTIONS: undefined, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    })
    child.stdin.on('error', () => {})
    const lines = createInterface({ input: child.stdout })
    const ready = await new Promise<z.infer<typeof localSession>>((resolve, reject) => {
      const fail = () => reject(new Error('The local knowledge service did not start'))
      const timer = setTimeout(() => { child.kill(); fail() }, 12_000)
      const onFailure = () => { clearTimeout(timer); fail() }
      child.once('error', onFailure)
      child.once('exit', onFailure)
      lines.once('line', (line) => {
        clearTimeout(timer)
        try { resolve(localSession.parse(JSON.parse(line))) } catch { child.kill(); fail() }
      })
    }).finally(() => lines.close())
    const workbench = new DesktopKnowledgeWorkbench(ready.origin)
    workbench.token = ready.token
    session.defaultSession.setCertificateVerifyProc((request, callback) => {
      if (request.hostname !== '127.0.0.1') { callback(-3); return }
      try { callback(new X509Certificate(request.certificate.data).fingerprint256 === ready.fingerprint ? 0 : -3) }
      catch { callback(-3) }
    })
    return { workbench, stop: () => child.stdin.end(), onExit: (callback: () => void) => child.once('exit', callback) }
  }

  async signIn(username: string, password: string, signal: AbortSignal): Promise<OutlineSignInResult> {
    const reply = await session.defaultSession.fetch(this.origin + '/local/sign-in', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }), credentials: 'omit', redirect: 'error', signal,
    })
    if (reply.status === 401) return 'invalid-credentials'
    if (!reply.ok) return 'unavailable'
    this.token = signInResult.parse(await reply.json()).data.token
    signal.throwIfAborted()
    return 'signed-in'
  }

  async clear() {
    const token = this.token
    if (!token) return
    const reply = await session.defaultSession.fetch(this.origin + knowledgeWorkbenchPath + '/end', {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, credentials: 'omit',
      redirect: 'error', signal: AbortSignal.timeout(3000),
    })
    if (reply.status !== 204 && reply.status !== 401) throw new Error('Local workbench session could not be ended')
    if (this.token === token) this.token = undefined
  }

  async handle(request: Request, endLogin: () => Promise<void>): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'POST' && url.pathname === knowledgeWorkbenchPath + '/end') {
      try { await this.clear() } catch { return new Response(null, { status: 503, headers: noStore }) }
      await endLogin()
      return new Response(null, { status: 204, headers: noStore })
    }
    const token = this.token
    if (!token) return new Response(null, { status: 401, headers: noStore })
    try {
      const contentType = request.headers.get('content-type')
      const headers = new Headers({ authorization: `Bearer ${token}` })
      if (contentType) headers.set('content-type', contentType)
      if (Number(request.headers.get('content-length')) > 25 * 1024 * 1024 + 64 * 1024) {
        return new Response(null, { status: 413, headers: noStore })
      }
      const body = request.method === 'POST' ? await request.arrayBuffer() : undefined
      const reply = await session.defaultSession.fetch(this.origin + url.pathname + url.search, {
        method: request.method, headers, body: body ?? null, credentials: 'omit', redirect: 'error',
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
      })
      const resultHeaders = new Headers(noStore)
      for (const header of ['content-type', 'content-disposition', 'x-content-type-options', 'content-security-policy']) {
        const value = reply.headers.get(header)
        if (value) resultHeaders.set(header, value)
      }
      return new Response(reply.body, { status: reply.status, headers: resultHeaders })
    } catch {
      return new Response(null, { status: 503, headers: noStore })
    }
  }
}
