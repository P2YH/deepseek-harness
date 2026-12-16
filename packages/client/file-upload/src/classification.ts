/** Non-secret upload policy shared by the local Host and loopback knowledge service. */
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { confirmDocument } from './windows-document.ts'

const messages = {
  restricted: '文件名含受限标识，已阻止上传。请联系文件责任人核实。',
  invalid: '无法校验文件名，已阻止上传。',
  unavailable: '无法完成文档密级确认，已阻止上传。',
  declined: '未确认文档为非密，已取消上传。',
} as const

type Outcome = keyof typeof messages | 'approved'
type Choice = 'yes' | 'cancel'
interface Audit {
  id: string
  time: string
  operator: string
  destination: string
  version: number
  choice: Choice | null
  result: Outcome
}

async function audit(event: Audit): Promise<void> {
  const directory = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'audit')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await appendFile(join(directory, 'document-check.jsonl'), JSON.stringify(event) + '\n', { mode: 0o600 })
}

function restricted(value: string): boolean {
  const text = value.normalize('NFKC').replace(/[\p{Cf}\p{Mn}]/gu, '')
  const compact = text.replace(/[\s\p{P}\p{S}]/gu, '')
  return /[绝絕機机秘祕]密|商密|涉密|禁止外传|不得外传|严禁外传|内部(?:资料|文件|使用|流转|发行|传阅|信息)|仅限内部|密级内部/u.test(compact)
    || /(?:^|[\s【[(（:：_-])内[\s._-]*部(?:$|[\s】\])）._-])/u.test(text)
}

/** A decision belongs to one selection, not to all files with the same name. */
export class DocumentCheck {
  private pending: Promise<void> = Promise.resolve()
  private readonly tickets = new Map<string, { name: string; scope: string; expires: number }>()

  /** @param services - Local confirmation and audit implementations. */
  constructor(private readonly services = { confirmDocument, audit }) {}

  /**
   * Ask once for a batch and issue one ticket per approved name.
   * @param names - Original names in selection order. No contents cross this boundary.
   * @param destination - Host-controlled operation label.
   * @param scope - Session or workspace and operation owning this selection.
   * @param signal - Picker lifetime.
   * @returns Single-use tickets; null entries were not selected or were restricted.
   */
  select(names: readonly string[], destination: string, scope: string, signal?: AbortSignal): Promise<(string | null)[]> {
    if (!Array.isArray(names) || !names.length || names.length > 100 || !scope || scope.length > 1024
      || names.some(name => typeof name !== 'string' || name.length > 255)) throw new Error(messages.invalid)
    const rows = names.map(name => ({
      name,
      reason: restricted(name) ? 'restricted' as const
        : !name.trim() || /[\p{Cc}\p{Cf}\\/]/u.test(name) ? 'invalid' as const : null,
    }))
    const run = this.pending.then(async () => {
      signal?.throwIfAborted()
      let selected: readonly number[] | undefined
      try {
        selected = rows.every(row => row.reason) ? [] : await this.services.confirmDocument(rows, destination, signal)
      } catch {
        selected = undefined
      }
      const operator = userInfo().username
      const decisions = rows.map(({ reason }, index): Audit => {
        const approved = !reason && !signal?.aborted && selected?.includes(index)
        return {
          id: randomUUID(), time: new Date().toISOString(), operator, destination, version: 3,
          choice: reason ? null : approved ? 'yes' : 'cancel',
          result: reason ?? (approved ? 'approved' : selected ? 'declined' : 'unavailable'),
        }
      })
      try {
        for (const event of decisions) await this.services.audit(event)
      } catch {
        throw new Error('无法记录文档密级校验结果，已阻止上传。')
      }
      signal?.throwIfAborted()
      if (!decisions.some(item => item.result === 'approved')) {
        const firstReason = rows[0]?.reason
        if (firstReason && rows.every(row => row.reason)) throw new Error(messages[firstReason])
        throw new Error(selected ? messages.declined : messages.unavailable)
      }
      const now = Date.now()
      for (const [id, ticket] of this.tickets) if (ticket.expires <= now) this.tickets.delete(id)
      if (this.tickets.size + rows.length > 4096) throw new Error(messages.unavailable)
      return rows.map(({ name }, index) => {
        if (decisions[index]?.result !== 'approved') return null
        const id = randomUUID()
        this.tickets.set(id, { name, scope, expires: now + 60 * 60 * 1000 })
        return id
      })
    })
    this.pending = run.then(() => {}, () => {})
    return run
  }

  /**
   * Silently redeem a ticket. Never prompt from an execution or retry path.
   * @param name - Original name supplied for storage.
   * @param scope - Receiving session or workspace and operation.
   * @param id - Opaque selection ticket.
   */
  consume(name: string, scope: string, id: unknown): void {
    const ticket = typeof id === 'string' ? this.tickets.get(id) : undefined
    if (!ticket || ticket.name !== name || ticket.scope !== scope || ticket.expires <= Date.now()) {
      throw new Error('文件未确认非密或确认已失效，请重新选择文件。')
    }
    this.tickets.delete(id as string)
  }

  /** Confirm one immediate import, such as a knowledge base attachment.
   * @param name - Original file name.
   * @param destination - Application operation.
   * @param signal - Request lifetime.
   * @returns Completion after selection and audit.
   */
  async require(name: string, destination: string, signal?: AbortSignal): Promise<void> {
    const [ticket] = await this.select([name], destination, destination, signal)
    this.consume(name, destination, ticket)
  }
}
