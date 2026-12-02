/** Mount the local React renderer before Electron reveals the welcome window. */
import '@deepseek-ai/dsh-client-ui-theme/src/styles/design-platform.css'
import '@deepseek-ai/dsh-client-ui-theme/src/styles/gradient-shadow-text.css'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Welcome } from './WelcomePage.tsx'
import { OutlineWelcome } from './OutlineWelcomePage.tsx'
import type { WelcomeRendererApi } from '../welcome-api.ts'

declare global {
  interface Window {
    dshWelcome: WelcomeRendererApi
  }
}

const container = document.getElementById('root')
if (container === null) throw new Error('desktop welcome: missing React root')
const root = createRoot(container)
const api = window.dshWelcome
flushSync(() => { root.render('submitOutline' in api ? <OutlineWelcome api={api} /> : <Welcome api={api} />) })
window.addEventListener('pagehide', () => { root.unmount() }, { once: true })
