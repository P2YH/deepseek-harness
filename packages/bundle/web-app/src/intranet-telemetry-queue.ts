/**
 * Anonymous intranet telemetry disk queue and HTTP/HTTPS batch uploader.
 * Persists a cross-upgrade random install_id, bounds local queue size and age,
 * batches events (30s or 100 items), retries with exponential backoff, and
 * supports an internal Root CA certificate without disabling TLS verification.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { join } from 'node:path'

/** Event categories supported by the intranet collector. */
export type IntranetTelemetryEventType =
  | 'app_started'
  | 'feature_started'
  | 'feature_finished'
  | 'llm_attempt_finished'

/** Terminal state of a feature or model attempt. */
export type IntranetTelemetryOutcome = 'success' | 'failed' | 'aborted' | 'unknown'

/** Whitelisted telemetry event record; never includes prompts, content, paths, or credentials. */
export interface IntranetTelemetryEvent {
  event_id: string
  event_type: IntranetTelemetryEventType
  install_id: string
  operation_id?: string
  feature?: string
  outcome?: IntranetTelemetryOutcome
  error_code?: string
  duration_ms?: number
  provider?: string
  model?: string
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
  cache_write_tokens?: number
  reasoning_tokens?: number
  total_tokens?: number
  usage_known?: boolean
  coverage_scope?: 'harness_adapter' | 'plugin_direct' | 'unknown'
  app_version: string
  platform: string
  arch?: string
  channel?: string
  account?: string
  occurred_at: number
}

/** Fields supplied by the caller before the queue adds installation metadata. */
export type IntranetTelemetryEventInput = Omit<
  IntranetTelemetryEvent,
  'event_id' | 'install_id' | 'app_version' | 'platform' | 'arch' | 'channel' | 'occurred_at'
> & {
  occurred_at?: number
}

/** Storage, retention, and batch delivery settings. */
export interface IntranetTelemetryQueueOptions {
  /** Target base origin or full batches URL (e.g. https://10.56.11.22:18443). */
  endpoint?: string
  /** Directory storing install-id.txt and queue.json (persisted across upgrades). */
  storageDir: string
  /** Optional PEM Root CA file path for intranet HTTPS verification. */
  caCertPath?: string
  appVersion: string
  platform?: string
  arch?: string
  channel?: string
  batchSize?: number
  flushIntervalMs?: number
  maxQueueEvents?: number
  maxRetentionDays?: number
  requestTimeoutMs?: number
  initialBackoffMs?: number
  maxBackoffMs?: number
  /** Custom sender hook for unit testing. */
  transport?: (url: string, body: string, timeoutMs: number, ca?: Buffer) => Promise<{ status: number; retryAfterSeconds?: number }>
}

const SAFE_ERROR_CODE_RE = /^[A-Za-z0-9._:-]{1,64}$/u
const SAFE_ACCOUNT_RE = /^[^\x00-\x1f\x7f]{1,128}$/u

function sanitizeErrorCode(code: string | undefined): string | undefined {
  if (!code) return undefined
  const trimmed = code.trim().slice(0, 64)
  return SAFE_ERROR_CODE_RE.test(trimmed) ? trimmed : 'UNKNOWN_ERROR'
}

function sanitizeAccount(account: string | undefined): string | undefined {
  if (!account) return undefined
  const trimmed = account.trim().slice(0, 128)
  return SAFE_ACCOUNT_RE.test(trimmed) ? trimmed : undefined
}

function writeAtomic(filePath: string, content: string): void {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  writeFileSync(tempPath, content, 'utf8')
  renameSync(tempPath, filePath)
}

function resolveBatchUrl(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/u, '')
  if (trimmed.endsWith('/api/v1/telemetry/batches')) return trimmed
  return `${trimmed}/api/v1/telemetry/batches`
}

function defaultTransport(
  urlStr: string,
  body: string,
  timeoutMs: number,
  ca?: Buffer,
): Promise<{ status: number; retryAfterSeconds?: number }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr)
    const isHttps = parsed.protocol === 'https:'
    const payload = Buffer.from(body, 'utf8')
    const reqFn = isHttps ? httpsRequest : httpRequest
    const req = reqFn(
      parsed,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(payload.length),
        },
        timeout: timeoutMs,
        ...(isHttps && ca ? { ca } : {}),
      },
      (res) => {
        res.resume()
        const retryAfterRaw = res.headers['retry-after']
        const retryAfterNum = typeof retryAfterRaw === 'string' ? Number(retryAfterRaw) : Number.NaN
        resolve({
          status: res.statusCode ?? 0,
          ...(Number.isFinite(retryAfterNum) && retryAfterNum > 0 ? { retryAfterSeconds: retryAfterNum } : {}),
        })
      },
    )
    req.on('timeout', () => {
      req.destroy(new Error('Telemetry upload timeout'))
    })
    req.on('error', reject)
    req.end(payload)
  })
}

/** Persists pending events between launches and retries delivery in batches. */
export class IntranetTelemetryQueue {
  /** Installation identifier attached to this queue's events. */
  readonly installId: string
  private readonly batchUrl: string | undefined
  private readonly queuePath: string
  private readonly accountPath: string
  private readonly caCert: Buffer | undefined
  private readonly appVersion: string
  private readonly platform: string
  private readonly arch: string
  private readonly channel: string | undefined
  private readonly batchSize: number
  private readonly flushIntervalMs: number
  private readonly maxQueueEvents: number
  private readonly maxRetentionMs: number
  private readonly requestTimeoutMs: number
  private readonly initialBackoffMs: number
  private readonly maxBackoffMs: number
  private readonly transport: NonNullable<IntranetTelemetryQueueOptions['transport']>

  private queue: IntranetTelemetryEvent[] = []
  private timer: ReturnType<typeof setInterval> | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private flushing: Promise<void> | undefined
  private consecutiveFailures = 0
  private nextAllowedSendAt = 0
  private disposed = false
  private explicitAccount: string | undefined
  private cachedFileAccount: { mtimeMs: number; value: string | undefined } = { mtimeMs: -1, value: undefined }

  /** @param options - Local storage and delivery configuration. */
  constructor(options: IntranetTelemetryQueueOptions) {
    mkdirSync(options.storageDir, { recursive: true })
    this.queuePath = join(options.storageDir, 'queue.json')
    this.accountPath = join(options.storageDir, 'account.txt')
    this.installId = this.loadOrCreateInstallId(join(options.storageDir, 'install-id.txt'))
    this.batchUrl = options.endpoint?.trim() ? resolveBatchUrl(options.endpoint) : undefined
    this.caCert = options.caCertPath && existsSync(options.caCertPath) ? readFileSync(options.caCertPath) : undefined
    this.appVersion = options.appVersion || '0.0.0'
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.channel = options.channel
    this.batchSize = Math.max(1, Math.min(200, options.batchSize ?? 100))
    this.flushIntervalMs = Math.max(1000, options.flushIntervalMs ?? 30_000)
    this.maxQueueEvents = Math.max(100, options.maxQueueEvents ?? 2000)
    this.maxRetentionMs = Math.max(1, options.maxRetentionDays ?? 14) * 86_400_000
    this.requestTimeoutMs = Math.max(1000, options.requestTimeoutMs ?? 10_000)
    this.initialBackoffMs = Math.max(1000, options.initialBackoffMs ?? 5_000)
    this.maxBackoffMs = Math.max(this.initialBackoffMs, options.maxBackoffMs ?? 10 * 60_000)
    this.transport = options.transport ?? defaultTransport

    this.loadQueueFromDisk()
    if (this.batchUrl) {
      this.timer = setInterval(() => {
        void this.flush()
      }, this.flushIntervalMs)
      this.timer.unref()
    }
  }

  private loadOrCreateInstallId(idPath: string): string {
    try {
      if (existsSync(idPath)) {
        const existing = readFileSync(idPath, 'utf8').trim()
        if (/^[A-Za-z0-9._:-]{8,128}$/u.test(existing)) return existing
      }
    } catch {
      // Fall through to generate a fresh install ID.
    }
    const created = randomUUID()
    try {
      writeAtomic(idPath, `${created}\n`)
    } catch {
      // Ignore write failures; keep in-memory ID for this run.
    }
    return created
  }

  private loadQueueFromDisk(): void {
    try {
      if (!existsSync(this.queuePath)) return
      const parsed = JSON.parse(readFileSync(this.queuePath, 'utf8')) as unknown
      if (!Array.isArray(parsed)) return
      const cutoff = Date.now() - this.maxRetentionMs
      const valid = parsed.filter((item): item is IntranetTelemetryEvent =>
        typeof item === 'object'
        && item !== null
        && typeof (item as Record<string, unknown>).event_id === 'string'
        && typeof (item as Record<string, unknown>).occurred_at === 'number'
        && (item as Record<string, unknown>).occurred_at as number >= cutoff,
      )
      this.queue = valid.slice(-this.maxQueueEvents)
    } catch {
      this.queue = []
    }
  }

  private persistQueue(): void {
    try {
      writeAtomic(this.queuePath, JSON.stringify(this.queue))
    } catch {
      // Best-effort persistence; never throw into host business logic.
    }
  }

  /**
   * Override the logged-in account attached to subsequent events.
   * @param account - Signed-in account identifier, or undefined when logged out.
   */
  setAccount(account: string | undefined): void {
    this.explicitAccount = sanitizeAccount(account)
  }

  private resolveCurrentAccount(inputAccount: string | undefined): string | undefined {
    const direct = sanitizeAccount(inputAccount)
    if (direct) return direct
    if (this.explicitAccount) return this.explicitAccount
    try {
      if (!existsSync(this.accountPath)) {
        this.cachedFileAccount = { mtimeMs: -1, value: undefined }
        return undefined
      }
      const mtimeMs = statSync(this.accountPath).mtimeMs
      if (mtimeMs === this.cachedFileAccount.mtimeMs) return this.cachedFileAccount.value
      const value = sanitizeAccount(readFileSync(this.accountPath, 'utf8'))
      this.cachedFileAccount = { mtimeMs, value }
      return value
    } catch {
      return undefined
    }
  }

  /**
   * Count events still in the queue.
   * @returns The number of events awaiting delivery.
   */
  pendingCount(): number {
    return this.queue.length
  }

  /**
   * Append an event and apply retention limits.
   * @param input - Event fields from the reporting feature.
   * @returns The normalized event with its generated identifier.
   */
  enqueue(input: IntranetTelemetryEventInput): IntranetTelemetryEvent {
    const now = Date.now()
    const safeErrorCode = sanitizeErrorCode(input.error_code)
    const account = this.resolveCurrentAccount(input.account)
    const event: IntranetTelemetryEvent = {
      event_id: randomUUID(),
      event_type: input.event_type,
      install_id: this.installId,
      ...(input.operation_id ? { operation_id: input.operation_id } : {}),
      ...(input.feature ? { feature: input.feature } : {}),
      ...(input.outcome ? { outcome: input.outcome } : {}),
      ...(safeErrorCode ? { error_code: safeErrorCode } : {}),
      ...(input.duration_ms !== undefined ? { duration_ms: Math.max(0, Math.round(input.duration_ms)) } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.input_tokens !== undefined ? { input_tokens: Math.max(0, Math.round(input.input_tokens)) } : {}),
      ...(input.output_tokens !== undefined ? { output_tokens: Math.max(0, Math.round(input.output_tokens)) } : {}),
      ...(input.cache_read_tokens !== undefined ? { cache_read_tokens: Math.max(0, Math.round(input.cache_read_tokens)) } : {}),
      ...(input.cache_write_tokens !== undefined ? { cache_write_tokens: Math.max(0, Math.round(input.cache_write_tokens)) } : {}),
      ...(input.reasoning_tokens !== undefined ? { reasoning_tokens: Math.max(0, Math.round(input.reasoning_tokens)) } : {}),
      ...(input.total_tokens !== undefined ? { total_tokens: Math.max(0, Math.round(input.total_tokens)) } : {}),
      ...(input.usage_known !== undefined ? { usage_known: input.usage_known } : {}),
      ...(input.coverage_scope ? { coverage_scope: input.coverage_scope } : {}),
      app_version: this.appVersion,
      platform: this.platform,
      arch: this.arch,
      ...(this.channel ? { channel: this.channel } : {}),
      ...(account ? { account } : {}),
      occurred_at: input.occurred_at ?? now,
    }

    const cutoff = now - this.maxRetentionMs
    const oldest = this.queue[0]
    if (oldest && oldest.occurred_at < cutoff) {
      this.queue = this.queue.filter(item => item.occurred_at >= cutoff)
    }
    this.queue.push(event)
    if (this.queue.length > this.maxQueueEvents) {
      this.queue.splice(0, this.queue.length - this.maxQueueEvents)
    }
    this.persistQueue()

    if (!this.disposed && this.batchUrl && this.queue.length >= this.batchSize) {
      void this.flush()
    }
    return event
  }

  /**
   * Deliver pending batches or join the in-flight flush.
   * @param options - Backoff and request timeout overrides.
   * @returns Completion of the delivery attempt.
   */
  flush(options?: { ignoreBackoff?: boolean; timeoutMs?: number }): Promise<void> {
    if (!this.batchUrl || this.queue.length === 0) return Promise.resolve()
    if (this.flushing) return this.flushing
    if (!options?.ignoreBackoff && Date.now() < this.nextAllowedSendAt) return Promise.resolve()

    const timeoutMs = options?.timeoutMs ?? this.requestTimeoutMs
    this.flushing = this.runFlushLoop(timeoutMs).finally(() => {
      this.flushing = undefined
    })
    return this.flushing
  }

  private async runFlushLoop(timeoutMs: number): Promise<void> {
    if (!this.batchUrl) return
    while (this.queue.length > 0) {
      const batch = this.queue.slice(0, this.batchSize)
      const batchIds = new Set(batch.map(item => item.event_id))
      try {
        const res = await this.transport(
          this.batchUrl,
          JSON.stringify({ events: batch }),
          timeoutMs,
          this.caCert,
        )
        if (res.status >= 200 && res.status < 300) {
          this.consecutiveFailures = 0
          this.nextAllowedSendAt = 0
          this.queue = this.queue.filter(item => !batchIds.has(item.event_id))
          this.persistQueue()
          continue
        }
        if (res.status === 400 || res.status === 413) {
          // Poison batch: drop so subsequent valid events are not blocked forever.
          this.queue = this.queue.filter(item => !batchIds.has(item.event_id))
          this.persistQueue()
          continue
        }
        this.scheduleBackoff(res.retryAfterSeconds ? res.retryAfterSeconds * 1000 : undefined)
        return
      } catch {
        this.scheduleBackoff()
        return
      }
    }
  }

  private scheduleBackoff(explicitDelayMs?: number): void {
    this.consecutiveFailures += 1
    const exponential = Math.min(this.maxBackoffMs, this.initialBackoffMs * (2 ** Math.min(10, this.consecutiveFailures - 1)))
    const delayMs = explicitDelayMs !== undefined ? Math.max(explicitDelayMs, this.initialBackoffMs) : exponential
    this.nextAllowedSendAt = Date.now() + delayMs
    if (!this.disposed && !this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined
        if (!this.disposed) void this.flush()
      }, delayMs)
      this.retryTimer.unref()
    }
  }

  /**
   * Stop scheduled retries and attempt a final flush.
   * @param flushTimeoutMs - Shutdown delivery timeout in milliseconds.
   * @returns Completion of queue shutdown.
   */
  async dispose(flushTimeoutMs = 1500): Promise<void> {
    this.disposed = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
    if (this.batchUrl && this.queue.length > 0) {
      await Promise.race([
        this.flush({ ignoreBackoff: true, timeoutMs: flushTimeoutMs }),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, flushTimeoutMs)
          t.unref()
        }),
      ]).catch(() => {})
    }
    this.persistQueue()
  }
}
