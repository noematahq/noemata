import type { EffectEmitRecordBase } from '@noemata/frames/shared/effects/trigger_context.ts';
import {
  SCOPE_ATTRIBUTES,
  WORKFLOW_SCOPE_NAME,
} from '@noemata/frames-schema/workflows/records/record_names.ts';
import { stringify } from '@noemata/std/stringify.ts';

/**
 * OTLP/JSON `AnyValue`, the wire encoding for an attribute value. An empty
 * object encodes a NULL array element. Keeping the element preserves array
 * positions when another array is paired with it. OTLP defines `{}` as "no
 * value set."
 */
export type AnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { doubleValue: number }
  | { arrayValue: { values: AnyValue[] } }
  | { kvlistValue: { values: KeyValue[] } }
  | Record<string, never>;

export interface KeyValue {
  key: string;
  value: AnyValue;
}

export function toKeyValueList(map: Record<string, unknown>): KeyValue[] {
  const entries: KeyValue[] = [];
  for (const [key, value] of Object.entries(map)) {
    const encoded = toAnyValue(value);
    if (encoded !== null) {
      entries.push({ key, value: encoded });
    }
  }
  return entries;
}

/**
 * Converts a value to OTLP `AnyValue`. Numbers become doubles. Top-level
 * `null` and `undefined` return `null`; array elements with those values
 * become `{}` to preserve their positions.
 */
export function toAnyValue(value: unknown): AnyValue | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (typeof value === 'boolean') {
    return { boolValue: value };
  }
  if (typeof value === 'number') {
    return { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map((item) => toAnyValue(item) ?? {}) } };
  }
  if (typeof value === 'object') {
    return { kvlistValue: { values: toKeyValueList(value as Record<string, unknown>) } };
  }
  return { stringValue: String(value) };
}

/**
 * `telemetry.*` tooling attributes describe the instrumentation producing the
 * record. Authored resource attributes identify the observed entity.
 */
const TOOLING_ATTRIBUTES: Record<string, unknown> = {
  'telemetry.sdk.name': 'noemata',
  'telemetry.sdk.language': 'nodejs',
};

export interface OTLPExportOptions {
  /**
   * The emitting server's own resource attributes, carried by records with
   * no authored resource identity. `null` when telemetry never initialized
   * (records then carry only the tooling attributes).
   */
  defaultResource: Record<string, unknown> | null;
  /** Server version reported by the `noemata.workflows` scope. */
  scopeVersion: string;
}

interface ScopeGroup<T> {
  ref: string;
  step: number;
  title: string;
  /** Milliseconds between the scheduled occurrence and the previous one. Null without an evaluation window. */
  intervalMs: number | null;
  workflowHash: string;
  records: T[];
}

interface ResourceGroup<T> {
  resource: Record<string, unknown>;
  scopes: ScopeGroup<T>[];
}

/** Groups records by resource identity, workflow reference, step, schedule interval, and definition hash. */
export function groupByResourceAndScope<T extends EffectEmitRecordBase>(
  records: readonly T[],
  defaultResource: Record<string, unknown> | null,
): ResourceGroup<T>[] {
  const resources = new Map<string, ResourceGroup<T>>();
  for (const record of records) {
    const authored = record.resourceAttributes !== null;
    const resource = authored
      ? { ...record.resourceAttributes, ...TOOLING_ATTRIBUTES }
      : { ...(defaultResource ?? {}), ...TOOLING_ATTRIBUTES };
    const resourceKey = authored ? stringify(record.resourceAttributes) : '';
    const entry = resources.get(resourceKey) ?? { resource, scopes: [] };
    const scope = entry.scopes.find(
      (candidate) =>
        candidate.ref === record.workflowRef &&
        candidate.step === record.stepIndex &&
        candidate.intervalMs === record.intervalMs &&
        candidate.workflowHash === record.workflowHash,
    );
    if (scope === undefined) {
      entry.scopes.push({
        ref: record.workflowRef,
        step: record.stepIndex,
        title: record.workflowTitle,
        intervalMs: record.intervalMs,
        workflowHash: record.workflowHash,
        records: [record],
      });
    } else {
      scope.records.push(record);
    }
    resources.set(resourceKey, entry);
  }
  return [...resources.values()];
}

/** The scope entry's OTLP/JSON form, shared verbatim by both encoders. */
export function scopeJSON(
  scope: Pick<ScopeGroup<unknown>, 'ref' | 'step' | 'title' | 'intervalMs' | 'workflowHash'>,
  scopeVersion: string,
): Record<string, unknown> {
  return {
    name: WORKFLOW_SCOPE_NAME,
    version: scopeVersion,
    attributes: toKeyValueList({
      [SCOPE_ATTRIBUTES.workflowRef]: scope.ref,
      [SCOPE_ATTRIBUTES.workflowTitle]: scope.title,
      [SCOPE_ATTRIBUTES.workflowStep]: scope.step,
      [SCOPE_ATTRIBUTES.workflowHash]: scope.workflowHash,
      [SCOPE_ATTRIBUTES.workflowIntervalSeconds]:
        scope.intervalMs === null ? null : scope.intervalMs / 1000,
    }),
  };
}
