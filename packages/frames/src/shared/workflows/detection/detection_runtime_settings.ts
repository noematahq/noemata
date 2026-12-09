import { createValidatorFromSchema, ts, type Schema } from '@noemata/tinyschema';
import { isExpression, parseExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { densifyFillValueSchema } from '@noemata/frames-schema/blocks/nodes/expressions/densify/densify_schema.ts';
import { changesDetectorOptionFields } from '@noemata/frames-schema/blocks/nodes/expressions/changes/changes_schema.ts';
import { workflowDurationSchema } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import {
  alertOrderBySchema,
  alertPersistenceSchema,
  resolvedValueComparatorSchema,
} from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type {
  DetectionDefinition,
  ResolvedDetectionBurnRate,
  ResolvedDetectionDefinition,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { burnRateAlertDefinition, burnRateLattice } from './burn_rate_lattice.ts';

const alertRuntimeSchema = (levels?: Schema) =>
  ts.object(
    {
      for: ts.oneOf([
        alertPersistenceSchema,
        ts.object(
          { up: alertPersistenceSchema, down: alertPersistenceSchema },
          { additionalProperties: false, minProperties: 1 },
        ),
      ]),
      ...(levels === undefined ? {} : { levels }),
      no_data: ts.string(['resolve', 'hold']),
      limit: ts.number({ minimum: 1, multipleOf: 1 }),
      order_by: alertOrderBySchema,
    },
    {
      ...(levels === undefined ? {} : { required: ['levels'] as const }),
      additionalProperties: false,
    },
  );

const transition = ts.oneOf([
  resolvedValueComparatorSchema,
  ts.object(
    { enter: resolvedValueComparatorSchema, leave: resolvedValueComparatorSchema },
    { required: ['enter'], additionalProperties: false },
  ),
]);
const thresholdLevels = ts.object(
  { info: transition, warning: transition, critical: transition },
  { additionalProperties: false, minProperties: 1 },
);
const integer = ts.number({ minimum: 1, multipleOf: 1 });
const identityInitialization = ts.oneOf([
  ts.robject({ batch: ts.boolean(false) }, { additionalProperties: false }),
  ts.robject({ max_source_range: workflowDurationSchema }, { additionalProperties: false }),
]);
const runtimeSettingsSchema = ts.taggedUnion([
  ts.robject({ extract: ts.object({ limit: integer }, { additionalProperties: false }) }),
  ts.robject({
    threshold: ts.object(
      {
        limit: integer,
        alert: alertRuntimeSchema(thresholdLevels),
      },
      { additionalProperties: false },
    ),
  }),
  ts.robject({
    changes: ts.object(
      {
        interval: workflowDurationSchema,
        window: workflowDurationSchema,
        fill: densifyFillValueSchema,
        kinds: changesDetectorOptionFields.kinds,
        min_magnitude: changesDetectorOptionFields.min_magnitude,
        min_segment_size: changesDetectorOptionFields.min_segment_size,
        seasonality: changesDetectorOptionFields.seasonality,
        alert: alertRuntimeSchema(),
      },
      { required: ['window'], additionalProperties: false },
    ),
  }),
  ts.robject({
    appears: ts.object(
      {
        remember: alertPersistenceSchema,
        initialization: identityInitialization,
        alert: alertRuntimeSchema(),
      },
      { additionalProperties: false },
    ),
  }),
  ts.robject({
    value_change: ts.object(
      {
        remember: workflowDurationSchema,
        initialization: identityInitialization,
        alert: alertRuntimeSchema(),
      },
      { additionalProperties: false },
    ),
  }),
  ts.robject({
    disappears: ts.object(
      {
        forget: alertPersistenceSchema,
        initialization: identityInitialization,
        alert: alertRuntimeSchema(),
      },
      { additionalProperties: false },
    ),
  }),
  ts.robject({
    burn_rate: ts.object(
      {
        objective: ts.number({ exclusiveMinimum: 0, exclusiveMaximum: 100 }),
        window: workflowDurationSchema,
        alert: alertRuntimeSchema(),
      },
      { required: ['objective', 'window'], additionalProperties: false },
    ),
  }),
]);
const runtimeSettingsValidator = createValidatorFromSchema(runtimeSettingsSchema);

/** The detection variants, by their `execute` key. */
export type DetectionKind =
  'extract' | 'threshold' | 'changes' | 'appears' | 'value_change' | 'disappears' | 'burn_rate';

const runtimeFields: Record<DetectionKind, readonly string[]> = {
  extract: ['limit'],
  threshold: ['limit'],
  changes: [
    'interval',
    'window',
    'fill',
    'kinds',
    'min_magnitude',
    'min_segment_size',
    'seasonality',
  ],
  appears: ['remember', 'initialization'],
  value_change: ['remember', 'initialization'],
  disappears: ['forget', 'initialization'],
  burn_rate: ['objective', 'window'],
};

/** Select runtime settings for expression evaluation, preserving staged SQL and emit inputs. */
export function detectionRuntimeSettings(input: DetectionDefinition): Record<string, unknown> {
  const [kind, detectionValue] = detectionEntry(input);
  const detection = detectionValue as Record<string, unknown>;
  const settings = pickPresent(detection, runtimeFields[kind]);
  if (kind !== 'extract' && isRecord(detection.alert)) {
    settings.alert = pickPresent(detection.alert, ['for', 'no_data', 'limit', 'order_by']);
    if (kind === 'threshold') {
      (settings.alert as Record<string, unknown>).levels = detection.alert.levels;
    }
  }
  return { [kind]: settings };
}

/** Validate evaluated settings before restoring the detector configuration for planning. */
export function applyDetectionRuntimeSettings(
  input: DetectionDefinition,
  resolved: unknown,
): ResolvedDetectionDefinition {
  const validation = runtimeSettingsValidator.validate(resolved);
  if (!validation.valid) {
    throw new DetectionConfigError(
      `detector runtime settings are invalid: ${JSON.stringify(validation.errors)}`,
    );
  }
  const [kind, detectionValue] = detectionEntry(input);
  const detection = detectionValue as Record<string, unknown>;
  const settings = (resolved as Record<string, Record<string, unknown>>)[kind]!;
  const next = { ...detection, ...settings };
  if (isRecord(detection.alert) && isRecord(settings.alert)) {
    next.alert = { ...detection.alert, ...settings.alert };
  }
  if (kind === 'burn_rate') {
    if (next.alert === true) {
      next.alert = burnRateAlertDefinition(burnRateLattice(next as ResolvedDetectionBurnRate));
    } else if (next.alert === false) {
      delete next.alert;
    }
  }
  return { [kind]: next } as ResolvedDetectionDefinition;
}

/** The variant a detection definition is, and its body. */
export function detectionEntry(input: DetectionDefinition): [DetectionKind, object] {
  if ('extract' in input) {
    return ['extract', input.extract];
  }
  if ('threshold' in input) {
    return ['threshold', input.threshold];
  }
  if ('changes' in input) {
    return ['changes', input.changes];
  }
  if ('appears' in input) {
    return ['appears', input.appears];
  }
  if ('value_change' in input) {
    return ['value_change', input.value_change];
  }
  if ('disappears' in input) {
    return ['disappears', input.disappears];
  }
  return ['burn_rate', input.burn_rate];
}

function pickPresent(source: Record<string, unknown>, fields: readonly string[]) {
  return Object.fromEntries(
    fields.filter((field) => Object.hasOwn(source, field)).map((field) => [field, source[field]]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The runtime settings of a detection: resolved from the workflow document
 * when every setting is a literal or a template parameter, and otherwise the
 * settings an `@expr/resolve` evaluates in each run.
 */
export type DetectionSettings =
  { readonly resolved: ResolvedDetectionDefinition } | { readonly perRun: Record<string, unknown> };

/**
 * The settings of `detection` under the template parameter values `params`.
 * Throws a `DetectionConfigError` for settings that resolve to invalid values.
 */
export function detectionSettings(
  detection: DetectionDefinition,
  params: Readonly<Record<string, unknown>>,
): DetectionSettings {
  return runtimeSettingsUnder(detection, detectionRuntimeSettings(detection), params);
}

/**
 * `runtime`, the runtime settings of `detection`, under the template
 * parameter values `params`. A reader that kept the runtime settings of a
 * template's detection passes them for each use, so they are read from the
 * detection once. Throws a `DetectionConfigError` for settings that resolve
 * to invalid values.
 */
export function runtimeSettingsUnder(
  detection: DetectionDefinition,
  runtime: Record<string, unknown>,
  params: Readonly<Record<string, unknown>>,
): DetectionSettings {
  const settings = templateSettings(runtime, params);
  return settings === null
    ? { perRun: runtime }
    : { resolved: applyDetectionRuntimeSettings(detection, settings.value) };
}

/**
 * The runtime settings with each `@expr/get_context` of a template
 * parameter replaced by the parameter's value and each `@expr/literal`
 * unwrapped, as `@expr/resolve` evaluates them in the run. `null` when a
 * setting holds another expression.
 */
export function templateSettings(
  value: unknown,
  params: Readonly<Record<string, unknown>>,
): { value: unknown } | null {
  if (isExpression(value)) {
    const { type, input } = parseExpression(value);
    if (type === '@expr/get_context' && typeof input === 'string' && Object.hasOwn(params, input)) {
      return { value: params[input] };
    }
    if (type === '@expr/literal') {
      return { value: input };
    }
    return null;
  }
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) {
      const resolved = templateSettings(item, params);
      if (resolved === null) {
        return null;
      }
      items.push(resolved.value);
    }
    return { value: items };
  }
  if (typeof value === 'object' && value !== null) {
    const entries: Array<[string, unknown]> = [];
    for (const [key, item] of Object.entries(value)) {
      const resolved = templateSettings(item, params);
      if (resolved === null) {
        return null;
      }
      entries.push([key, resolved.value]);
    }
    return { value: Object.fromEntries(entries) };
  }
  return { value };
}
