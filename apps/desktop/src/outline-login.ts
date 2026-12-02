/** Phase one uses the existing local Outline and Keycloak deployment. */
import { BrowserWindow, type Session } from 'electron'
import type { DesktopLocale } from './locale.ts'
import type { OutlineSignInResult } from './welcome-api.ts'
import { openWelcomeWindow } from './welcome-window.ts'

export const outlineWorkspace = 'dsh-plugin-knowledge-base'
export const localOutline = 'http://127.0.0.1:13000/'
const startUrl = new URL('/auth/oidc', localOutline)
const callbackUrl = new URL('/auth/oidc.callback', localOutline)
const identityAuthorization = new URL('http://127.0.0.1:18080/realms/dsh-local/protocol/openid-connect/auth')
const identitySubmission = new URL('/realms/dsh-local/login-actions/authenticate', identityAuthorization)

/** Match the fixed local services, including loopback aliases. */
export function isLocalOutlineService(url: URL): boolean {
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '')
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
    && (url.port === startUrl.port || url.port === identityAuthorization.port)
}

function matches(value: string, endpoint: URL): boolean {
  const url = URL.parse(value)
  return url !== null && !url.username && !url.password && url.origin === endpoint.origin && url.pathname === endpoint.pathname
}

async function hasOutlineAccount(browserSession: Session, signal: AbortSignal): Promise<boolean> {
  const response = await browserSession.fetch(new URL('/api/auth.info', localOutline).href, {
    method: 'POST', credentials: 'include', redirect: 'error', signal,
    headers: { 'content-type': 'application/json' }, body: '{}',
  })
  if (!response.ok) return false
  const body = await response.json() as { data?: { user?: { id?: unknown }; team?: { id?: unknown } } }
  return typeof body.data?.user?.id === 'string' && typeof body.data.team?.id === 'string'
}

async function signIn(browserSession: Session, username: string, password: string, signal: AbortSignal): Promise<OutlineSignInResult> {
  signal.throwIfAborted()
  const auth = new BrowserWindow({
    show: false, skipTaskbar: true,
    webPreferences: {
      session: browserSession, nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, devTools: false, webviewTag: false, navigateOnDragDrop: false, disableDialogs: true,
    },
  })
  const close = (): void => { if (!auth.isDestroyed()) auth.destroy() }
  signal.addEventListener('abort', close, { once: true })
  const contents = auth.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-attach-webview', (event) => { event.preventDefault() })
  contents.on('will-frame-navigate', (event) => { event.preventDefault() })
  contents.on('login', (event, _details, _authInfo, respond) => { event.preventDefault(); respond() })

  let submitted = false
  let returned = false
  contents.on('will-redirect', (event, value, _inPlace, mainFrame) => {
    if (mainFrame && !submitted && matches(value, identityAuthorization)) return
    if (mainFrame && submitted && matches(value, callbackUrl)) {
      returned = true
      return
    }
    const url = URL.parse(value)
    if (mainFrame && returned && url?.origin === callbackUrl.origin && !url.username && !url.password) return
    event.preventDefault()
  })

  try {
    await contents.loadURL(startUrl.href)
    if (!matches(contents.getURL(), identityAuthorization)) return 'unavailable'
    const action: unknown = await contents.executeJavaScript(`(() => {
      const form = document.getElementById('kc-form-login');
      return form instanceof HTMLFormElement && form.method === 'post' ? form.action : null;
    })()`)
    if (typeof action !== 'string' || !matches(action, identitySubmission)) return 'unavailable'
    signal.throwIfAborted()
    submitted = true
    // Post directly to the validated form action without inserting credentials into page scripts or URLs.
    const data = new URLSearchParams({ username, password, credentialId: '' })
    await contents.loadURL(action, {
      extraHeaders: 'Content-Type: application/x-www-form-urlencoded\n',
      postData: [{ type: 'rawData', bytes: Buffer.from(data.toString()) }],
    })
    if (returned && await hasOutlineAccount(browserSession, signal)) return 'signed-in'
    if (matches(contents.getURL(), identitySubmission) || matches(contents.getURL(), identityAuthorization)) {
      const rejected: unknown = await contents.executeJavaScript('Boolean(document.querySelector(\'#kc-form-login input[aria-invalid="true"]\'))')
      if (rejected === true) return 'invalid-credentials'
    }
    return 'unavailable'
  } finally {
    signal.removeEventListener('abort', close)
    close()
  }
}

/** Own the desktop authorization state and the native local account welcome. */
export class DesktopOutlineLogin {
  private loginWindow: BrowserWindow | undefined
  private opening: Promise<void> | undefined
  private access: 'locked' | 'guest' | 'account' = 'locked'

  get workspaceUnlocked(): boolean { return this.access !== 'locked' }
  get knowledgeAllowed(): boolean { return this.access === 'account' }
  get window(): BrowserWindow | undefined { return this.loginWindow }

  async show(
    locale: DesktopLocale,
    workspaceSession: () => Session,
    clearWorkspace: () => Promise<void>,
    onWorkspaceEntry: () => Promise<void>,
  ): Promise<void> {
    const existing = this.loginWindow
    if (existing !== undefined && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
      return
    }
    this.opening ??= this.open(locale, workspaceSession, clearWorkspace, onWorkspaceEntry)
      .finally(() => { this.opening = undefined })
    return this.opening
  }

  private async open(
    locale: DesktopLocale,
    workspaceSession: () => Session,
    clearWorkspace: () => Promise<void>,
    onWorkspaceEntry: () => Promise<void>,
  ): Promise<void> {
    const lifetime = new AbortController()
    let pending = false
    const canEnter = (): boolean => !pending && !this.workspaceUnlocked && !lifetime.signal.aborted
    const enter = async (access: 'guest' | 'account'): Promise<void> => {
      lifetime.signal.throwIfAborted()
      this.access = access
      try {
        await onWorkspaceEntry()
      } catch (error) {
        this.access = 'locked'
        throw error
      }
      if (!window.isDestroyed()) window.close()
    }
    const window = await openWelcomeWindow(locale, {
      enterOutlineGuest: async () => {
        if (!canEnter()) return 'unavailable'
        pending = true
        try {
          await enter('guest')
          return 'entered'
        } catch {
          return 'unavailable'
        } finally {
          pending = false
        }
      },
      submitOutline: async (username, password) => {
        if (!canEnter()) return 'unavailable'
        pending = true
        try {
          const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)])
          const result = await signIn(workspaceSession(), username, password, signal)
          if (result !== 'signed-in') return result
          signal.throwIfAborted()
          await enter('account')
          return result
        } catch {
          return 'unavailable'
        } finally {
          // Retire failed or interrupted sessions so another attempt cannot inherit their cookies.
          if (!this.knowledgeAllowed) await clearWorkspace().catch(() => undefined)
          pending = false
        }
      },
    })
    this.loginWindow = window
    window.once('closed', () => {
      lifetime.abort()
      if (this.loginWindow === window) this.loginWindow = undefined
    })
  }
}
