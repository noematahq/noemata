import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import { createContextKey } from '../blocks/runtime/context/context_key.ts';
import type { ResolvedConnectorEntry } from '../connectors/connector_entry.ts';
import type { CommandRunner } from '../commands/command_runner.ts';
import type { AgentSessionService } from './agent_session_service.ts';
import type { HTTPService } from './http_service.ts';
import type { EmitBatch } from './emit_batch.ts';

/** One record produced by `@expr/log`. */
export interface EffectLogRecord {
  level: 'debug' | 'info' | 'warn' | 'error';
  /** The resolved message, or `null` when none was authored. */
  message: string | null;
  /** The step input — table inputs as row records. */
  input: unknown;
  runId: string;
  stepIndex: number;
}

/**
 * The fields every record produced by `@expr/emit` carries, whatever its
 * signal: the runtime identity the sink stamps on the scope, and the
 * authored per-row values. The per-record runtime attributes (`runId`,
 * `occurrence`) reach the wire on log records only — a metric data point's
 * attributes are its series identity, and any per-run or per-point stamp
 * would fork the series; a replayed metric batch lands as identical rows
 * the max-then-sum read absorbs, so metrics need no dedup id either.
 */
export interface EffectEmitRecordBase {
  /** Record time, epoch milliseconds. */
  timestamp: number;
  /**
   * ISO occurrence time of the evaluation that produced the record
   * (`noemata.workflow.occurrence`), or `null` for a run with no evaluation
   * window.
   */
  occurrence: string | null;
  /** The authored per-row attribute values. */
  attributes: Record<string, unknown>;
  /**
   * Authored resource identity, or `null` for the emitting process's own
   * resource (the default: the server is the workload producing this
   * judgment). When present, the sink emits under this identity plus its own
   * `telemetry.*` tooling attributes — the resource-spec split for
   * on-behalf-of producers.
   */
  resourceAttributes: Record<string, unknown> | null;
  runId: string;
  stepIndex: number;
  workflowRef: string;
  /** The workflow's display title, copied into the record's scope. */
  workflowTitle: string;
  /** Milliseconds between this scheduled occurrence and the previous one. Null without an evaluation window. */
  intervalMs: number | null;
  /** The executable definition fingerprint. */
  workflowHash: string;
  /** The frame of the workflow's workflows file; `null` for a workflow without a host frame. */
  workflowFrame: WorkflowFrame | null;
}

/** The frame of a workflows file, as workflow records stamp it. */
export interface WorkflowFrame {
  /** Frame id, e.g. `@opentelemetry/services/checkout`. */
  frameId: string;
  /** Route, e.g. `@opentelemetry/services/{ServiceName}`. */
  routeId: string;
}

/**
 * One OTel log record — one input row, one record. The fields mirror the
 * OTLP log record the sink builds from it; everything an author can steer
 * is authored vocabulary, and the runtime contributes only identity
 * (`runId`/`stepIndex`/`workflowRef`, which the sink stamps under the
 * reserved `noemata.workflow.*` attribute namespace).
 */
export interface EffectEmitLogRecord extends EffectEmitRecordBase {
  signal: 'log';
  /** The record's top-level `EventName`. */
  eventName: string;
  /** The deterministic dedup id (`noemata.event.id`) — authored or defaulted, never absent. */
  eventId: string;
  severity: 'debug' | 'info' | 'warn' | 'error';
  /** The record body — JSON-safe (a string, number, map, or list) — or `null` when none was authored. */
  body: unknown;
}

/** The OTLP metric identity every metric data point carries. */
interface EffectEmitMetricBase extends EffectEmitRecordBase {
  name: string;
  description: string | null;
  unit: string | null;
}

/** One monotonic delta-sum data point; `timestamp`/`startTimestamp` are its bucket bounds. */
export interface EffectEmitMetricSumRecord extends EffectEmitMetricBase {
  signal: 'metric_sum';
  value: number;
  /** Interval start, epoch milliseconds. */
  startTimestamp: number;
}

/** One gauge data point — an instantaneous reading. */
export interface EffectEmitMetricGaugeRecord extends EffectEmitMetricBase {
  signal: 'metric_gauge';
  value: number;
}

/** One delta-histogram data point: a pre-aggregated count and sum, one +Inf bucket. */
export interface EffectEmitMetricHistogramRecord extends EffectEmitMetricBase {
  signal: 'metric_histogram';
  count: number;
  sum: number;
  /** Interval start, epoch milliseconds. */
  startTimestamp: number;
}

export type EffectEmitMetricRecord =
  EffectEmitMetricSumRecord | EffectEmitMetricGaugeRecord | EffectEmitMetricHistogramRecord;

/** One record produced by `@expr/emit`, discriminated by its OTLP signal. */
export type EffectEmitRecord = EffectEmitLogRecord | EffectEmitMetricRecord;

export function isEmitLogRecord(record: EffectEmitRecord): record is EffectEmitLogRecord {
  return record.signal === 'log';
}

/**
 * What a trigger host grants effects, beyond identity. Granted where the host
 * is constructed (an executor pool today; a UI-action runner later), not per
 * run: execution requests stay structured-clone-safe so they can cross a
 * worker-thread boundary, which rules out functions on the request. Per-run
 * authorization arrives later as data on the request, narrowing what the host
 * granted.
 */
export interface EffectServices {
  /** Executes, previews, or denies a prepared HTTP operation. */
  http: HTTPService;
  /** Starts, previews, or denies the agent sessions of one `@expr/agent_session` invocation. */
  agentSessions: AgentSessionService;
  /** Runs, previews, or denies the commands of `@expr/command` in workflow steps. */
  commands: CommandRunner;
  /** Sink for `@expr/log` records — the server logger in production, a capture in tests. */
  log: (record: EffectLogRecord) => void;
  emit: {
    /** Submit records for delivery or preview; production delivery is non-blocking and best-effort. */
    send: (batch: EmitBatch) => void;
    /**
     * Whether the host has a collector or preview capture. Detectors requiring
     * emission reject an unavailable service before evaluation. Explicit emit
     * steps remain best-effort when no collector is configured.
     */
    available: boolean;
  };
}

/**
 * What an effect requires from its host: per-invocation identity plus the
 * granted {@link EffectServices}. Every triggered evaluation is a
 * journaled run through the executor — a schedule occurrence today, a UI or
 * API trigger later — so identity is always a `(runId, stepIndex)` pair.
 * Seeded per step by `@expr/step`; an effect compiled without it fails with
 * {@link import('./effect_errors.ts').EffectOutsideTriggerError} — the runtime
 * half of the containment guarantee (the schema and registry halves keep
 * effects out of frames in the first place).
 */
export interface TriggerContextValue extends EffectServices {
  /** Secret declarations pinned with the workflow; contains no credential values. */
  secretDefinitions: ReadonlyMap<string, SecretDefinition>;
  /** The resolved entries of the connectors pinned with the workflow, keyed by `<path>#<name>`. */
  connectors: ReadonlyMap<string, ResolvedConnectorEntry>;
  /** The run this step belongs to. */
  runId: string;
  stepIndex: number;
  /** The definition the run executes — `<file>#<name>`; event correlation. */
  workflowRef: string;
  /** The workflow's display title. */
  workflowTitle: string;
  /** Milliseconds between this scheduled occurrence and the previous one. Null without an evaluation window. */
  intervalMs: number | null;
  /** The executable definition fingerprint. */
  workflowHash: string;
  /** The frame of the workflow's workflows file; `null` for a workflow without a host frame. */
  workflowFrame: WorkflowFrame | null;
  /**
   * Deterministic for each `(runId, stepIndex)` and `then` branch name, and
   * stable across resume attempts.
   * `@expr/log` has no receiver to deduplicate at; effects that talk to
   * external receivers send it (e.g. as an `Idempotency-Key` header) so a step
   * re-executed after a lease takeover deduplicates there.
   */
  idempotencyKey: string;
  /** The run's lifetime: shutdown, lease loss, or a per-run timeout. */
  signal: AbortSignal;
}

export const TriggerContext = createContextKey<TriggerContextValue>('Trigger');
