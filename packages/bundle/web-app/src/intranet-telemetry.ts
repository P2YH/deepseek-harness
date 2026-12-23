/**
 * Anonymous intranet telemetry Cordis service for Xiaoyou Desktop.
 * Mounted only in desktop intranet mode (bypasses account-bound official analytics).
 *
 * Collects:
 *  - app_started: once per Host process launch
 *  - feature_started / feature_finished: chat turns (via session/event) and plugin
 *    operations (via ctx.intranetTelemetry.startFeature, e.g. ppt_generate, document_edit)
 *  - llm_attempt_finished: every Harness LlmRuntime stream attempt (via llm/stream waterfall),
 *    inheriting operation_id and feature across retries, compaction, and child sessions.
 *
 * @module @deepseek-ai/dsh-web-app/intranet-telemetry
 */
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  IntranetTelemetryQueue,
  type IntranetTelemetryOutcome,
  type IntranetTelemetryQueueOptions,
} from './intranet-telemetry-queue.ts'

/** Host configuration for the intranet event collector and local queue. */
export interface IntranetTelemetryConfig {
  enabled: boolean
  endpoint?: string
  storageDir?: string
  caCertPath?: string
  appVersion?: string
  channel?: string
  batchSize: number
  flushIntervalMs: number
  maxQueueEvents: number
  maxRetentionDays: number
}

/** Identifies an active operation and records its outcome once. */
export interface FeatureHandle {
  readonly operationId: string
  readonly feature: string
  finish(outcome: Exclude<IntranetTelemetryOutcome, 'unknown'>, errorCode?: string): void
}

/** Feature identity and optional correlation identifiers. */
export interface StartFeatureInput {
  feature: string
  sessionId?: string
  operationId?: string
}

interface SessionBinding {
  operationId: string
  feature: string
  owner: 'plugin' | 'chat'
  startedAt: number
}

interface LlmStreamOptionsLike {
  provider: string
  model: string
  sessionId?: string
  signal?: AbortSignal
  purpose?: string
}

interface TokenUsageLike {
  inputTokens: number
  outputTokens: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

interface FinishReasonLike {
  kind: string
  failure?: { code?: string }
}

interface StreamChunkLike {
  type: string
  usage?: TokenUsageLike
  reason?: FinishReasonLike
}

interface SessionEventLike {
  type: string
  data?: {
    reason?: { kind?: string; error?: { code?: string } }
    parentSessionId?: string
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    intranetTelemetry: IntranetTelemetryService
  }
}

function mapTurnReasonToOutcome(kind: string | undefined): Exclude<IntranetTelemetryOutcome, 'unknown'> {
  if (kind === 'completed' || kind === 'max-tokens') return 'success'
  if (kind === 'aborted') return 'aborted'
  return 'failed'
}

/** Associates model attempts with feature operations and queues usage events. */
export class IntranetTelemetryService extends Service {
  static Config = z.object({
    enabled: z.boolean().default(true),
    endpoint: z.string(),
    storageDir: z.string(),
    caCertPath: z.string(),
    appVersion: z.string(),
    channel: z.string(),
    batchSize: z.number().step(1).min(1).max(200).default(100),
    flushIntervalMs: z.number().step(1).min(1000).max(300_000).default(30_000),
    maxQueueEvents: z.number().step(1).min(100).max(20_000).default(2000),
    maxRetentionDays: z.number().step(1).min(1).max(90).default(14),
  })

  private readonly queue: IntranetTelemetryQueue | undefined
  private readonly sessionBindings = new Map<string, SessionBinding>()
  private readonly parentSessions = new Map<string, string>()
  private appStartedRecorded = false

  /**
   * @param ctx - Host service context.
   * @param config - Telemetry settings from the application.
   * @param queueOverride - Optional queue settings for the current process.
   */
  constructor(
    ctx: Context,
    config: Partial<IntranetTelemetryConfig>,
    queueOverride?: IntranetTelemetryQueueOptions,
  ) {
    super(ctx, 'intranetTelemetry')

    const enabled = config.enabled !== false
    if (enabled) {
      const storageDir = config.storageDir
        || process.env.DSH_TELEMETRY_STORAGE_DIR
        || join(homedir(), '.dsh', 'intranet-telemetry')
      const endpoint = config.endpoint
        || process.env.DSH_TELEMETRY_ENDPOINT
        || process.env.DSH_DESKTOP_TELEMETRY_ORIGIN
        || undefined
      const caCertPath = config.caCertPath
        || process.env.DSH_TELEMETRY_CA_CERT
        || undefined
      const appVersion = config.appVersion
        || process.env.DSH_CLIENT_VERSION
        || '0.0.0'
      const channel = config.channel
        || process.env.DSH_DESKTOP_UPDATE_CHANNEL
        || undefined

      this.queue = new IntranetTelemetryQueue({
        ...(endpoint ? { endpoint } : {}),
        storageDir,
        ...(caCertPath ? { caCertPath } : {}),
        appVersion,
        ...(channel ? { channel } : {}),
        batchSize: config.batchSize ?? 100,
        flushIntervalMs: config.flushIntervalMs ?? 30_000,
        maxQueueEvents: config.maxQueueEvents ?? 2000,
        maxRetentionDays: config.maxRetentionDays ?? 14,
        ...queueOverride,
      })

      this.installListeners(ctx)
      this.recordAppStarted()

      ctx.effect(() => async () => {
        await this.queue?.dispose(1500)
      })
    }
  }

  private installListeners(ctx: Context): void {
    const anyCtx = ctx as unknown as {
      on(event: string, listener: (...args: unknown[]) => unknown): () => void
    }

    // 1. Track chat turns & session parent lineage via session/event
    anyCtx.on('session/event', (sessionRaw: unknown, eventRaw: unknown) => {
      const session = sessionRaw as { id?: string; parentId?: string } | undefined
      const event = eventRaw as SessionEventLike | undefined
      const sessionId = session?.id
      if (!sessionId || !event?.type) return

      if (session?.parentId) {
        this.parentSessions.set(sessionId, session.parentId)
      }
      if (event.data?.parentSessionId) {
        this.parentSessions.set(sessionId, event.data.parentSessionId)
      }

      if (event.type === 'turn/start') {
        // Do not overwrite an explicit plugin binding (e.g. ppt_generate, document_edit)
        // or a child session inheriting a parent's active operation.
        if (this.resolveAttribution(sessionId) !== undefined) return
        const operationId = randomUUID()
        const startedAt = Date.now()
        this.sessionBindings.set(sessionId, {
          operationId,
          feature: 'chat',
          owner: 'chat',
          startedAt,
        })
        this.queue?.enqueue({
          event_type: 'feature_started',
          operation_id: operationId,
          feature: 'chat',
          occurred_at: startedAt,
        })
        return
      }

      if (event.type === 'turn/end') {
        const binding = this.sessionBindings.get(sessionId)
        if (!binding || binding.owner !== 'chat') return
        this.sessionBindings.delete(sessionId)
        const now = Date.now()
        const outcome = mapTurnReasonToOutcome(event.data?.reason?.kind)
        const errorCode = outcome === 'failed' ? event.data?.reason?.error?.code : undefined
        this.queue?.enqueue({
          event_type: 'feature_finished',
          operation_id: binding.operationId,
          feature: binding.feature,
          outcome,
          ...(errorCode ? { error_code: errorCode } : {}),
          duration_ms: now - binding.startedAt,
          occurred_at: now,
        })
      }
    })

    // 2. Intercept every Harness LLM adapter attempt via llm/stream waterfall
    anyCtx.on('llm/stream', (optionsRaw: unknown, nextRaw: unknown) => {
      const options = optionsRaw as LlmStreamOptionsLike
      const next = nextRaw as () => AsyncIterable<StreamChunkLike>
      const inner = next()
      return this.wrapLlmStream(options, inner)
    })
  }

  private resolveAttribution(sessionId: string | undefined): { operationId: string; feature: string } | undefined {
    let current = sessionId
    const visited = new Set<string>()
    while (current && !visited.has(current)) {
      visited.add(current)
      const binding = this.sessionBindings.get(current)
      if (binding) return { operationId: binding.operationId, feature: binding.feature }
      current = this.parentSessions.get(current)
    }
    return undefined
  }

  private async * wrapLlmStream(
    options: LlmStreamOptionsLike,
    inner: AsyncIterable<StreamChunkLike>,
  ): AsyncGenerator<StreamChunkLike> {
    const startedAt = Date.now()
    const attribution = this.resolveAttribution(options.sessionId)
    let lastUsage: TokenUsageLike | undefined
    let finishReason: FinishReasonLike | undefined
    let emitted = false

    const emitAttempt = (threw: boolean) => {
      if (emitted) return
      emitted = true
      const now = Date.now()
      let outcome: IntranetTelemetryOutcome = 'unknown'
      let errorCode: string | undefined

      if (finishReason) {
        if (finishReason.kind === 'stop' || finishReason.kind === 'tool-calls' || finishReason.kind === 'max-tokens') {
          outcome = 'success'
        } else if (finishReason.kind === 'aborted') {
          outcome = 'aborted'
          errorCode = finishReason.failure?.code ?? 'ABORTED'
        } else if (finishReason.kind === 'error') {
          outcome = 'failed'
          errorCode = finishReason.failure?.code ?? 'LLM_ERROR'
        }
      } else if (threw) {
        outcome = options.signal?.aborted ? 'aborted' : 'failed'
        errorCode = options.signal?.aborted ? 'ABORTED' : 'STREAM_ERROR'
      } else {
        // Consumer exited early (e.g. break/return) without reaching a finish chunk.
        outcome = 'aborted'
        errorCode = options.signal?.aborted ? 'ABORTED' : 'STREAM_CLOSED_EARLY'
      }

      const usageKnown = lastUsage !== undefined
      this.queue?.enqueue({
        event_type: 'llm_attempt_finished',
        ...(attribution?.operationId ? { operation_id: attribution.operationId } : {}),
        feature: attribution?.feature ?? 'unattributed',
        outcome,
        ...(errorCode ? { error_code: errorCode } : {}),
        duration_ms: now - startedAt,
        provider: options.provider,
        model: options.model,
        usage_known: usageKnown,
        ...(lastUsage ? {
          input_tokens: lastUsage.inputTokens,
          output_tokens: lastUsage.outputTokens,
          ...(lastUsage.cacheReadTokens !== undefined ? { cache_read_tokens: lastUsage.cacheReadTokens } : {}),
          ...(lastUsage.cacheWriteTokens !== undefined ? { cache_write_tokens: lastUsage.cacheWriteTokens } : {}),
          ...(lastUsage.reasoningTokens !== undefined ? { reasoning_tokens: lastUsage.reasoningTokens } : {}),
          ...(lastUsage.totalTokens !== undefined ? { total_tokens: lastUsage.totalTokens } : {}),
        } : {}),
        coverage_scope: 'harness_adapter',
        occurred_at: now,
      })
    }

    let threw = false
    try {
      for await (const chunk of inner) {
        if (chunk.type === 'usage' && chunk.usage) {
          lastUsage = chunk.usage
        } else if (chunk.type === 'finish' && chunk.reason) {
          finishReason = chunk.reason
        }
        yield chunk
      }
    } catch (error) {
      threw = true
      throw error
    } finally {
      emitAttempt(threw)
    }
  }

  /** Record startup at most once per service instance. */
  recordAppStarted(): void {
    if (this.appStartedRecorded || !this.queue) return
    this.appStartedRecorded = true
    this.queue.enqueue({
      event_type: 'app_started',
    })
  }

  /**
   * Start tracking a feature and optionally associate it with a Session.
   * @param input - Feature and operation identifiers.
   * @returns A handle for recording the final outcome.
   */
  startFeature(input: StartFeatureInput): FeatureHandle {
    const operationId = input.operationId || randomUUID()
    const feature = input.feature
    const startedAt = Date.now()
    let finished = false

    if (input.sessionId) {
      this.sessionBindings.set(input.sessionId, {
        operationId,
        feature,
        owner: 'plugin',
        startedAt,
      })
    }

    this.queue?.enqueue({
      event_type: 'feature_started',
      operation_id: operationId,
      feature,
      occurred_at: startedAt,
    })

    return {
      operationId,
      feature,
      finish: (outcome, errorCode) => {
        if (finished) return
        finished = true
        if (input.sessionId) {
          const current = this.sessionBindings.get(input.sessionId)
          if (current?.operationId === operationId) {
            this.sessionBindings.delete(input.sessionId)
          }
        }
        const now = Date.now()
        this.queue?.enqueue({
          event_type: 'feature_finished',
          operation_id: operationId,
          feature,
          outcome,
          ...(errorCode ? { error_code: errorCode } : {}),
          duration_ms: now - startedAt,
          occurred_at: now,
        })
      },
    }
  }

  /**
   * Attribute subsequent Session activity to an existing operation.
   * @param sessionId - Session to observe.
   * @param operationId - Existing operation identifier.
   * @param feature - Feature responsible for the operation.
   * @returns A callback that releases this binding unless it was replaced.
   */
  bindSessionOperation(sessionId: string, operationId: string, feature: string): () => void {
    const startedAt = Date.now()
    this.sessionBindings.set(sessionId, { operationId, feature, owner: 'plugin', startedAt })
    return () => {
      const current = this.sessionBindings.get(sessionId)
      if (current?.operationId === operationId) {
        this.sessionBindings.delete(sessionId)
      }
    }
  }

  /**
   * Request delivery without waiting for the next retry.
   * @param timeoutMs - Optional request timeout in milliseconds.
   * @returns Completion of the delivery attempt.
   */
  setAccount(account: string | undefined): void {
    this.queue?.setAccount(account)
  }

  flushNow(timeoutMs?: number): Promise<void> {
    return this.queue?.flush({ ignoreBackoff: true, ...(timeoutMs !== undefined ? { timeoutMs } : {}) }) ?? Promise.resolve()
  }

  /** Number of events awaiting delivery, or zero when disabled. */
  get pendingEvents(): number {
    return this.queue?.pendingCount() ?? 0
  }

  /** Persistent installation identifier, absent when the queue is disabled. */
  get installId(): string | undefined {
    return this.queue?.installId
  }
}

export default IntranetTelemetryService
