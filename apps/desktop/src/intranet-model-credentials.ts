/** Deployment-owned intranet keys provisioned below user-managed credentials. */
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

const REFERENCE = 'DIZHI_API_KEY'

/**
 * Fill the missing Dizhi home dotenv key from an explicitly bundled deployment file.
 * Managed credentials and inherited environment retain their existing precedence.
 * The caller selects the file only for a packaged intranet application.
 * @param home - Harness home shared by Desktop and its Host.
 * @param seedPath - Packaged deployment JSON containing the Dizhi key.
 * @returns After the locked, atomic dotenv write; repeated calls preserve existing values.
 */
export async function seedIntranetModelCredentials(home: string, seedPath: string): Promise<void> {
  let key: string
  try {
    const value: unknown = JSON.parse(await readFile(seedPath, 'utf8'))
    if (typeof value !== 'object' || value === null || Object.keys(value).length !== 2 || !('version' in value) || value.version !== 1
      || !('refs' in value) || typeof value.refs !== 'object' || value.refs === null || Array.isArray(value.refs)) throw Error()
    const refs = value.refs
    if (Object.keys(refs).some(ref => ![REFERENCE, 'HEZHI_API_KEY', 'HEZHI_DSV4_API_KEY'].includes(ref))
      || !(REFERENCE in refs) || typeof refs[REFERENCE] !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/u.test(refs[REFERENCE])) throw Error()
    key = refs[REFERENCE]
  } catch {
    // JSON parser errors can contain the credential-bearing source line.
    throw new Error('desktop intranet credentials: invalid deployment file')
  }
  await mkdir(home, { recursive: true, mode: 0o700 })
  const path = join(home, '.env')
  await withFileLock(path, async () => {
    let previous = ''
    try { previous = await readFile(path, 'utf8') }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    let current: NodeJS.Dict<string>
    try { current = parseEnv(previous.replace(/^\uFEFF/u, '')) }
    catch { throw new Error('desktop intranet credentials: invalid home dotenv') }
    if (current[REFERENCE]) return
    const separator = previous.length > 0 && !previous.endsWith('\n') ? '\n' : ''
    await writeFileAtomic(path, `${previous}${separator}${REFERENCE}=${key}\n`, { mode: 0o600, dirMode: 0o700 })
  })
}
