import type { SignInAttemptId } from '@deepseek-ai/dsh-deepseek-account/types'
/** Native welcome window and its presentation-only renderer. */

import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, ipcMain, type BrowserWindowConstructorOptions, type IpcMainInvokeEvent } from 'electron'
import type { DesktopLocale } from './locale.ts'
import { outlineWelcomeTitle, WELCOME_IPC, type OutlineWelcomeOperations, type WelcomeOperations } from './welcome-api.ts'

/**
 * Resolve the fixed-size welcome window's native material and controls.
 * @param platform - operating system hosting Electron.
 * @param locale - shell-owned localized copy.
 * @param outline - whether to show the local Outline account flow.
 * @returns sandboxed window options for the native welcome page.
 */
export function welcomeWindowOptions(platform: NodeJS.Platform, locale: DesktopLocale, outline = false): BrowserWindowConstructorOptions {
  return {
    width: 600,
    height: 700,
    useContentSize: true,
    center: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: outline ? outlineWelcomeTitle(locale) : locale.messages.welcomeTitle,
    backgroundColor: platform === 'darwin' || platform === 'win32' ? '#00000000' : '#FFFFFF',
    ...(platform === 'darwin' ? {
      titleBarStyle: 'hidden',
      trafficLightPosition: { x: 21, y: 21 },
      vibrancy: 'menu',
      visualEffectState: 'active',
    } as const : {}),
    ...(platform === 'win32' ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: '#0F1115', height: 42 },
      backgroundMaterial: 'acrylic',
    } as const : {}),
    webPreferences: {
      preload: fileURLToPath(new URL('./preload-welcome.cjs', import.meta.url)),
      additionalArguments: [`--dsh-welcome-locale=${locale.id}`, ...(outline ? ['--dsh-welcome-outline'] : [])],
      ...(outline ? { devTools: false } : {}),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  }
}

let disposeActiveHandlers: (() => void) | undefined

/**
 * Open the process's sole welcome window with desktop-owned operations.
 * Replaces IPC ownership immediately; the caller closes the previous native window.
 * @param locale - shell-owned localized copy.
 * @param operations - operations available in the selected welcome flow.
 * @returns the visible window; a failed load destroys it before rejecting.
 */
export async function openWelcomeWindow(
  locale: DesktopLocale, operations: WelcomeOperations | OutlineWelcomeOperations,
): Promise<BrowserWindow> {
  const options = welcomeWindowOptions(process.platform, locale, 'submitOutline' in operations)
  const window = new BrowserWindow(options)
  disposeActiveHandlers?.()
  let active = true
  const disposeHandlers = (): void => {
    if (!active) return
    active = false
    for (const channel of [
      WELCOME_IPC.analyticsEnabled, WELCOME_IPC.analytics, WELCOME_IPC.takeNotice, WELCOME_IPC.saveApiKey,
      WELCOME_IPC.skip, WELCOME_IPC.start, WELCOME_IPC.cancel, WELCOME_IPC.copyLink,
      WELCOME_IPC.submitOutline, WELCOME_IPC.enterOutlineGuest,
    ]) {
      ipcMain.removeHandler(channel)
    }
    disposeActiveHandlers = undefined
  }
  disposeActiveHandlers = disposeHandlers
  const assertSender = (event: IpcMainInvokeEvent): void => {
    if (!active || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('desktop welcome: rejected action from an unowned frame')
    }
  }
  if ('submitOutline' in operations) {
    window.removeMenu()
    ipcMain.handle(WELCOME_IPC.enterOutlineGuest, (event) => {
      assertSender(event)
      return operations.enterOutlineGuest()
    })
    ipcMain.handle(WELCOME_IPC.submitOutline, (event, username: unknown, password: unknown) => {
      assertSender(event)
      if (typeof username !== 'string' || typeof password !== 'string'
        || username.trim() === '' || username.length > 254 || password.length === 0 || password.length > 1024) {
        return 'invalid-credentials'
      }
      return operations.submitOutline(username.trim(), password)
    })
  } else {
    ipcMain.handle(WELCOME_IPC.analyticsEnabled, (event) => {
      assertSender(event)
      return operations.analyticsEnabled()
    })
    ipcMain.handle(WELCOME_IPC.analytics, async (event, eventName: unknown, attributes: unknown) => {
      assertSender(event)
      if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) throw new Error('desktop welcome: invalid analytics attributes')
      if (eventName === 'auth_page_click' && 'button_name' in attributes && Object.keys(attributes).length === 1
        && (attributes.button_name === 'sign_in' || attributes.button_name === 'api-key')) {
        await operations.analytics?.(eventName, { button_name: attributes.button_name })
      } else if ((eventName === 'auth_page_view' || eventName === 'api_key_save_click') && Object.keys(attributes).length === 0) {
        await operations.analytics?.(eventName, {})
      } else throw new Error('desktop welcome: invalid analytics event')
    })
    ipcMain.handle(WELCOME_IPC.takeNotice, async (event) => { assertSender(event); return operations.takeNotice() })
    ipcMain.handle(WELCOME_IPC.saveApiKey, async (event, value: unknown) => {
      assertSender(event)
      if (typeof value !== 'string' || !/^[\x21-\x7e]+$/.test(value)) return { ok: false }
      return operations.saveApiKey(value)
    })
    ipcMain.handle(WELCOME_IPC.skip, async (event) => {
      assertSender(event)
      await operations.skip()
    })
    ipcMain.handle(WELCOME_IPC.start, async (event) => { assertSender(event); return operations.startSignIn() })
    ipcMain.handle(WELCOME_IPC.cancel, async (event, id: unknown) => {
      assertSender(event)
      if (typeof id !== 'string') throw new Error('desktop welcome: invalid attempt')
      return operations.cancelSignIn(id as SignInAttemptId)
    })
    ipcMain.handle(WELCOME_IPC.copyLink, async (event, id: unknown) => {
      assertSender(event)
      if (typeof id !== 'string') throw new Error('desktop welcome: invalid attempt')
      return operations.copySignInLink(id as SignInAttemptId)
    })
  }
  window.once('closed', disposeHandlers)
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => { event.preventDefault() })
  try {
    await window.loadFile(join(app.getAppPath(), 'renderer', 'welcome.html'))
  } catch (error) {
    disposeHandlers()
    if (!window.isDestroyed()) window.destroy()
    throw error
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Another window can replace ownership during loadFile.
  if (active && !window.isDestroyed()) {
    window.show()
    if (!('submitOutline' in operations)) void operations.analytics?.('auth_page_view', {})
  }
  return window
}
