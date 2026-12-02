/** The local account form uses the desktop welcome layout and credential fields. */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { outlineWelcomeTitle, type OutlineWelcomeApi } from '../welcome-api.ts'

const copy = {
  zh: {
    guest: '以游客身份继续', guestPending: '正在进入工作台…',
    guestUnavailable: '暂时无法进入工作台，请重试。',
    guestNote: '游客可使用工作台，知识库需登录后访问。',
    username: '账号', password: '密码', pending: '正在登录…',
    invalid: '账号或密码不正确。',
    unavailable: '无法完成登录，请检查本机账号服务后重试。',
  },
  en: {
    guest: 'Continue as guest', guestPending: 'Opening the workspace…',
    guestUnavailable: 'Could not open the workspace. Try again.',
    guestNote: 'Guests can use the workspace. Sign in to access the knowledge base.',
    username: 'Username', password: 'Password', pending: 'Signing in…',
    invalid: 'The username or password is incorrect.',
    unavailable: 'Could not sign in. Check the local account service and try again.',
  },
}

export function OutlineWelcome({ api }: { api: OutlineWelcomeApi }) {
  const title = outlineWelcomeTitle(api)
  const text = api.id === 'zh-CN' ? copy.zh : copy.en
  const username = useRef<HTMLInputElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const [action, setAction] = useState<'sign-in' | 'guest'>()
  const [error, setError] = useState<'invalid-credentials' | 'unavailable' | 'guest-unavailable'>()
  const busy = action !== undefined

  useEffect(() => {
    document.documentElement.lang = api.id === 'zh-CN' ? 'zh-CN' : 'en'
    document.title = title
    username.current?.focus()
  }, [api.id, title])
  useEffect(() => {
    if (error === 'invalid-credentials' || error === 'unavailable') password.current?.focus()
  }, [error])

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    const account = username.current?.value.trim()
    const field = password.current
    if (submitting.current || !account || field === null || field.value === '') return
    submitting.current = true
    setAction('sign-in')
    setError(undefined)
    try {
      const result = api.submitOutline(account, field.value)
      field.value = ''
      const outcome = await result
      if (outcome !== 'signed-in') setError(outcome)
    } catch {
      setError('unavailable')
    } finally {
      field.value = ''
      submitting.current = false
      setAction(undefined)
    }
  }

  async function enterGuest(): Promise<void> {
    if (submitting.current) return
    submitting.current = true
    setAction('guest')
    setError(undefined)
    if (password.current !== null) password.current.value = ''
    try {
      if (await api.enterOutlineGuest() !== 'entered') setError('guest-unavailable')
    } catch {
      setError('guest-unavailable')
    } finally {
      submitting.current = false
      setAction(undefined)
    }
  }

  const invalid = error === 'invalid-credentials'
  const errorText = invalid ? text.invalid : error === 'guest-unavailable' ? text.guestUnavailable : text.unavailable
  return <>
    <div className="titlebar" aria-hidden="true" />
    <main className="welcome" aria-labelledby="outline-title">
      <img className="brand" src="assets/welcome-brand.svg" alt={api.messages.welcomeBrand} width="472" height="40" />
      <form id="outline-form" className="key-form outline-sign-in" onSubmit={(event) => { void submit(event) }} aria-busy={busy}>
        <header className="key-heading">
          <h1 id="outline-title">{title}</h1>
        </header>
        <div className="key-field outline-credentials">
          <label className="visually-hidden" htmlFor="outline-username">{text.username}</label>
          <input ref={username} id="outline-username" autoComplete="username" autoCapitalize="off" spellCheck={false}
            required maxLength={254} placeholder={text.username} disabled={busy} onChange={() => { setError(undefined) }} />
          <label className="visually-hidden" htmlFor="outline-password">{text.password}</label>
          <input ref={password} id="outline-password" type="password" autoComplete="current-password" required maxLength={1024}
            aria-invalid={invalid} aria-describedby="outline-error" placeholder={text.password} disabled={busy}
            onChange={() => { setError(undefined) }} />
          <p id="outline-error" className="key-error" role="alert" hidden={error === undefined}>
            {errorText}
          </p>
        </div>
      </form>
      <div className="actions">
        <button id="outline-submit" className="primary" type="submit" form="outline-form" disabled={busy}>
          {action === 'sign-in' ? text.pending : api.messages.welcomeSignIn}
        </button>
        <button id="outline-guest" className="secondary" type="button" disabled={busy} aria-describedby="outline-guest-note"
          onClick={() => { void enterGuest() }}>
          {action === 'guest' ? text.guestPending : text.guest}
        </button>
        <p id="outline-guest-note" className="outline-guest-note">{text.guestNote}</p>
      </div>
    </main>
  </>
}
