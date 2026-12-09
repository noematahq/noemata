import Handlebars from 'handlebars';
import { stringify } from '@noemata/std/stringify.ts';
import { toJSONSafe } from '@noemata/table/json_safe.ts';
import { readEpochMillis } from '@noemata/table/read_epoch_millis.ts';
import type { Table, TableField } from '@noemata/table/table.ts';
import type { EmitSeverity } from '@noemata/frames-schema/effects/emit_schema.ts';
import { recordEventId } from '../workflows/records/record_ids.ts';
import type {
  PlannedValue,
  EmitChildPlan,
  LogEmitChildPlan,
  MetricEmitChildPlan,
} from './emit_plan.ts';
import type {
  EffectEmitLogRecord,
  EffectEmitMetricRecord,
  EffectEmitRecord,
  EffectEmitRecordBase,
} from './trigger_context.ts';
import { EmitProjectionError } from './effect_errors.ts';
import { EMIT_SEVERITIES } from './emit_severities.ts';
import type { EmitBatch, EmitIdentity } from './emit_batch.ts';

/**
 * Materialize each child independently; failed projections do not discard successful siblings.
 */
export function materializeEmitBatch(batch: EmitBatch): {
  records: EffectEmitRecord[];
  failures: EmitProjectionError[];
} {
  if ('records' in batch) {
    return { records: batch.records, failures: [] };
  }
  const { children, projected, identity, defaults } = batch.projection;
  const records: EffectEmitRecord[] = [];
  const failures: EmitProjectionError[] = [];
  children.forEach((child, index) => {
    const label = 'log' in child ? child.log.eventName : child.metric.name;
    try {
      records.push(...projectionRecords(child, identity, projected, defaults));
    } catch (error) {
      failures.push(new EmitProjectionError(index, label, error));
    }
  });

  return { records, failures };
}

/**
 * Per-row reader for one planned value: a constant, the run's workflow ref
 * `workflowRef` with a suffix, a projected column, or an in-memory render.
 * Column values are read one cell at a time, so a reader decodes only the
 * rows it is called for.
 */
function reader(
  projected: Table,
  planned: PlannedValue | null,
  workflowRef: string,
): ((row: number) => unknown) | null {
  if (planned === null) {
    return null;
  }
  if ('conditional' in planned) {
    const condition = projected.getChild(planned.conditional.alias);
    const matched = reader(projected, planned.conditional.value, workflowRef)!;
    const otherwise = reader(projected, planned.conditional.otherwise, workflowRef);
    return (row) => (condition.raw(row) ? matched(row) : (otherwise?.(row) ?? null));
  }
  if ('literal' in planned) {
    return () => planned.literal;
  }
  if ('workflowRef' in planned) {
    const value = `${workflowRef}${planned.workflowRef.suffix}`;
    return () => value;
  }
  if ('lookup' in planned) {
    const values = projected.getChild(planned.lookup.alias);
    return (row) => {
      const key = values.raw(row);
      return typeof key === 'string' && Object.hasOwn(planned.lookup.values, key)
        ? planned.lookup.values[key]
        : planned.lookup.fallback;
    };
  }
  if ('handlebars' in planned) {
    // Compile in the delivery isolate; functions cannot travel with the instructions.
    const template = Handlebars.compile(planned.handlebars, { noEscape: true });
    const columns = Object.entries(planned.columns).map(
      ([key, alias]) => [key, projected.getChild(alias)] as const,
    );
    return (row) =>
      template(
        Object.fromEntries(columns.map(([key, values]) => [key, toJSONSafe(values.raw(row))])),
      );
  }
  const values = projected.getChild(planned.alias);
  return (row) => values.raw(row);
}

/** The projected column's field for an alias-planned value, `null` otherwise. */
function plannedField(projected: Table, planned: PlannedValue | null): TableField | null {
  if (planned === null || !('alias' in planned)) {
    return null;
  }
  return projected.fields().find((field) => field.name === planned.alias) ?? null;
}

interface ProjectionDefaults {
  defaultTime: number;
  defaultStart: number;
  occurrence: string | null;
}

function projectionRecords(
  child: EmitChildPlan,
  trigger: EmitIdentity,
  projected: Table,
  defaults: ProjectionDefaults,
): EffectEmitRecord[] {
  const shared = 'log' in child ? child.log : child.metric;
  const rows = matchingRows(projected, shared.whereAlias);
  if (rows.length === 0) {
    return [];
  }
  const time = reader(projected, shared.time, trigger.workflowRef);
  const timeField = plannedField(projected, shared.time);
  const attributeReaders = Object.entries(shared.attributes).map(
    ([name, planned]) => [name, reader(projected, planned, trigger.workflowRef)!] as const,
  );
  const resourceReaders =
    shared.resources === null
      ? null
      : Object.entries(shared.resources).map(
          ([name, planned]) => [name, reader(projected, planned, trigger.workflowRef)!] as const,
        );

  const contexts = rows.map((row) => {
    const attributes: Record<string, unknown> = {};
    for (const [name, read] of attributeReaders) {
      const value = read(row);
      if (value !== null && value !== undefined) {
        attributes[name] = toJSONSafe(value);
      }
    }
    let resourceAttributes: Record<string, unknown> | null = null;
    if (resourceReaders !== null) {
      resourceAttributes = {};
      for (const [name, read] of resourceReaders) {
        const value = read(row);
        if (value !== null && value !== undefined) {
          resourceAttributes[name] = toJSONSafe(value);
        }
      }
    }
    return {
      row,
      timestamp:
        time === null ? defaults.defaultTime : rowEpochMillis(timeField, 'time', time(row), row),
      attributes,
      resourceAttributes,
    };
  });

  return 'log' in child
    ? logRecords(child.log, contexts, projected, trigger, defaults)
    : metricRecords(child.metric, contexts, projected, trigger, defaults);
}

/** The rows whose `whereAlias` column matches, or all rows when no where column is configured. */
function matchingRows(projected: Table, whereAlias: string | null): number[] {
  const rows: number[] = [];
  if (whereAlias === null) {
    for (let row = 0; row < projected.numRows; row++) {
      rows.push(row);
    }
    return rows;
  }
  const where = projected.getChild(whereAlias).toArray() as readonly unknown[];
  for (let row = 0; row < projected.numRows; row++) {
    if (rowMatches(where[row])) {
      rows.push(row);
    }
  }
  return rows;
}

interface RowContext {
  row: number;
  timestamp: number;
  attributes: Record<string, unknown>;
  resourceAttributes: Record<string, unknown> | null;
}

function recordBase(
  context: RowContext,
  trigger: EmitIdentity,
  occurrence: string | null,
): EffectEmitRecordBase {
  return {
    timestamp: context.timestamp,
    attributes: context.attributes,
    resourceAttributes: context.resourceAttributes,
    occurrence,
    runId: trigger.runId,
    stepIndex: trigger.stepIndex,
    workflowRef: trigger.workflowRef,
    workflowTitle: trigger.workflowTitle,
    intervalMs: trigger.intervalMs,
    workflowHash: trigger.workflowHash,
    workflowFrame: trigger.workflowFrame,
  };
}

function logRecords(
  child: LogEmitChildPlan,
  contexts: readonly RowContext[],
  projected: Table,
  trigger: EmitIdentity,
  defaults: ProjectionDefaults,
): EffectEmitRecord[] {
  const severity = reader(projected, child.severityValue, trigger.workflowRef);
  const body = reader(projected, child.body, trigger.workflowRef);
  const id =
    child.idAlias === null
      ? null
      : reader(projected, { alias: child.idAlias }, trigger.workflowRef)!;
  const ordinals = new Map<string, number>();
  return contexts.map((context) => {
    const bodyValue = body === null ? null : body(context.row);
    const record: Omit<EffectEmitLogRecord, 'eventId'> = {
      signal: 'log',
      eventName: child.eventName,
      severity:
        severity === null ? child.severity! : readSeverity(severity(context.row), context.row),
      body: bodyValue === null || bodyValue === undefined ? null : toJSONSafe(bodyValue),
      ...recordBase(context, trigger, defaults.occurrence),
    };
    const eventId =
      id === null
        ? defaultEventId(
            [
              record.eventName,
              record.timestamp,
              record.severity,
              record.body,
              record.attributes,
              record.resourceAttributes,
            ],
            ordinals,
          )
        : authoredEventId(id(context.row), context.row);
    return { ...record, eventId };
  });
}

function metricRecords(
  child: MetricEmitChildPlan,
  contexts: readonly RowContext[],
  projected: Table,
  trigger: EmitIdentity,
  defaults: ProjectionDefaults,
): EffectEmitRecord[] {
  const value = reader(projected, child.value, trigger.workflowRef);
  const count = reader(projected, child.count, trigger.workflowRef);
  const sum = reader(projected, child.sum, trigger.workflowRef);
  const startTime = reader(projected, child.startTime, trigger.workflowRef);
  const startTimeField = plannedField(projected, child.startTime);

  return contexts.map((context): EffectEmitMetricRecord => {
    const base = recordBase(context, trigger, defaults.occurrence);
    const startTimestamp =
      startTime === null
        ? defaults.defaultStart
        : deltaStart(
            rowEpochMillis(startTimeField, 'start_time', startTime(context.row), context.row),
            context.timestamp,
            context.row,
          );
    const descriptor = { name: child.name, description: child.description, unit: child.unit };
    if (child.signal === 'metric_histogram') {
      return {
        signal: 'metric_histogram',
        ...descriptor,
        count: metricCount(count!(context.row), context.row),
        sum: metricNumber(sum!(context.row), 'sum', context.row),
        startTimestamp,
        ...base,
      };
    }
    if (child.signal === 'metric_sum') {
      const reading = metricNumber(value!(context.row), 'value', context.row);
      if (reading < 0) {
        throw new TypeError(
          `@expr/emit: a metric_sum is a monotonic delta, so value must be non-negative per row, got ${reading} at row ${context.row}.`,
        );
      }
      return { signal: 'metric_sum', ...descriptor, value: reading, startTimestamp, ...base };
    }
    return {
      signal: 'metric_gauge',
      ...descriptor,
      value: metricNumber(value!(context.row), 'value', context.row),
      ...base,
    };
  });
}

/** An authored delta-interval start must not follow the point time. */
function deltaStart(startTimestamp: number, timestamp: number, row: number): number {
  if (startTimestamp > timestamp) {
    throw new TypeError(
      `@expr/emit: start_time is after time at row ${row} (${startTimestamp} > ${timestamp}); a delta interval cannot end before it starts.`,
    );
  }
  return startTimestamp;
}

/**
 * The default id: a hash of the record's emitted values and time plus an
 * ordinal among identical rows — content-based, so reordering distinct rows
 * leaves every id unchanged, a replay reproduces them, and genuinely
 * identical rows stay distinct.
 */
function defaultEventId(content: unknown[], ordinals: Map<string, number>): string {
  const key = stringify(content);
  const ordinal = ordinals.get(key) ?? 0;
  ordinals.set(key, ordinal + 1);
  return recordEventId([content, ordinal]);
}

function authoredEventId(value: unknown, row: number): string {
  if (value === null || value === undefined) {
    throw new TypeError(`@expr/emit: the id expression evaluated to NULL at row ${row}.`);
  }
  return String(value);
}

function rowMatches(value: unknown): boolean {
  return value === true || Number(value) === 1;
}

function readSeverity(value: unknown, row: number): EmitSeverity {
  const text = value === null || value === undefined ? '' : String(value);
  if ((EMIT_SEVERITIES as readonly string[]).includes(text)) {
    return text as EmitSeverity;
  }
  throw new TypeError(
    `@expr/emit: severity must evaluate to one of ${EMIT_SEVERITIES.join(', ')} per row, got ${JSON.stringify(value)} at row ${row}.`,
  );
}

/** A metric reading as a finite double; anything else fails the projection. */
function metricNumber(value: unknown, position: string, row: number): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'bigint'
        ? Number(value)
        : typeof value === 'string' && value.trim() !== ''
          ? Number(value)
          : Number.NaN;
  if (!Number.isFinite(parsed)) {
    throw new TypeError(
      `@expr/emit: ${position} must evaluate to a finite number per row, got ${JSON.stringify(toJSONSafe(value))} at row ${row}.`,
    );
  }
  return parsed;
}

/**
 * A histogram count as a non-negative integer. It encodes into a uint64
 * wire field, where a fractional or negative value would fail the whole
 * request at the collector instead of this one projection here.
 */
function metricCount(value: unknown, row: number): number {
  const parsed = metricNumber(value, 'count', row);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new TypeError(
      `@expr/emit: count must evaluate to a non-negative integer per row, got ${parsed} at row ${row}.`,
    );
  }
  return parsed;
}

/**
 * The per-row time read: {@link readEpochMillis} over the projected column's
 * type (`null` for a literal), with the failing row named — a bad time fails
 * its projection, never the batch.
 */
function rowEpochMillis(
  field: TableField | null,
  position: string,
  value: unknown,
  row: number,
): number {
  try {
    return readEpochMillis(field?.type ?? null, value);
  } catch (error) {
    throw new TypeError(
      `@expr/emit: the ${position} value at row ${row} is unreadable: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
