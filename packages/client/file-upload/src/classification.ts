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
type Choice = 'yes' | 'no' | 'unknown' | 'cancel'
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

/** Check just the original name, then require an independent local decision per upload. */
export class DocumentCheck {
  private pending: Promise<void> = Promise.resolve()

  /** @param services - Local confirmation and audit implementations. */
  constructor(private readonly services = { confirmDocument, audit }) {}

  /**
   * Serialize prompts so simultaneous uploads cannot steal focus from another decision.
   * @param name - Original file name, or a Host-provided label for a pasted image.
   * @param destination - Fixed application operation, never a filename or user input.
   * @param signal - Cancellation of the originating request.
   * @returns Completion only after an affirmative decision and successful audit.
   */
  async require(name: string, destination: string, signal?: AbortSignal): Promise<void> {
    const run = this.pending.then(async () => {
      signal?.throwIfAborted()
      let choice: Choice | null = null
      let result: Outcome
      if (restricted(name)) {
        result = 'restricted'
      } else if (!name.trim() || name.length > 255 || /[\p{Cc}\p{Cf}\\/]/u.test(name)) {
        result = 'invalid'
      } else {
        try {
          choice = await this.services.confirmDocument(name, destination, signal)
          signal?.throwIfAborted()
          result = choice === 'yes' ? 'approved' : 'declined'
        } catch {
          result = 'unavailable'
        }
      }
      try {
        await this.services.audit({
          id: randomUUID(), time: new Date().toISOString(), operator: userInfo().username,
          destination, version: 2, choice, result,
        })
      } catch {
        throw new Error('无法记录文档密级校验结果，已阻止上传。')
      }
      signal?.throwIfAborted()
      if (result !== 'approved') throw new Error(messages[result])
    })
    this.pending = run.catch(() => {})
    return run
  }
}
