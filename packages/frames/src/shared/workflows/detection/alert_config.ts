import type { AlertLevel } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import { parseWorkflowDuration } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import {
  configuredAlertLevels,
  type AlertLevelCondition,
  type AlertOrderBy,
  type AlertPersistence,
  type AlertStateDefinition,
} from '@noemata/frames-schema/workflows/detection/alert_schema.ts';

/** A persistence gate. External variant: an occurrence count, or elapsed occurrence time. */
export type AlertPersistenceGate = { occurrences: number } | { durationMs: number };

/**
 * Why the scheduler retires a workflow's open alerts: the workflow's
 * `version` changed, the workflow was disabled (`enabled: false` or
 * `schedule: false`), or the workflow was deleted.
 */
export type AlertRetireReason = 'version' | 'disabled' | 'deleted';

/**
 * The statement that computes the presence marker and each level's enter
 * and leave flag: the evaluation, which selects them as columns
 * (`ALERT_FLAG_COLUMNS`), or the transition, which computes them from the
 * value column and each level's comparator condition.
 */
export type AlertFlagSource = 'evaluation' | 'transition';

/** The machine's normalized configuration — everything its queries read. */
export interface AlertMachineConfig {
  /** The configured levels, highest rank first. */
  levels: readonly AlertLevel[];
  up: AlertPersistenceGate;
  down: AlertPersistenceGate;
  noData: 'resolve' | 'hold';
  /** Cap on instances holding machine state; `null` is uncapped. */
  limit: number | null;
  /** Authored admission ordering; `null` uses the default ranking. */
  orderBy: AlertOrderBy | null;
  /** The evaluation column holding the numeric reading; `null` when the variant has none. */
  valueColumn: string | null;
  /**
   * Each configured level's condition in record vocabulary: stamped as
   * `alert.condition.*` on enter-kind records, and — for comparators — the
   * admission ranking's condition distance and the flags a transition
   * computes. Empty when the variant supplies none.
   */
  conditions: Partial<Record<AlertLevel, AlertLevelCondition>>;
  /** See {@link AlertFlagSource}. */
  flags: AlertFlagSource;
  /**
   * Set for a retirement run: every firing instance takes a `retired`
   * transition with this reason, and the machine carries no state forward.
   * `null` for an evaluation run.
   */
  retire: AlertRetireReason | null;
}

export function alertMachineConfig(input: {
  definition: AlertStateDefinition<unknown>;
  valueColumn: string | null;
  conditions: Partial<Record<AlertLevel, AlertLevelCondition>>;
  flags: AlertFlagSource;
  retire: AlertRetireReason | null;
}): AlertMachineConfig {
  const { definition } = input;
  const persistence = definition.for;
  const directional =
    typeof persistence === 'object' && persistence !== null
      ? persistence
      : { up: persistence, down: undefined };
  return {
    levels: configuredAlertLevels(definition),
    up: persistenceGate(directional.up),
    down: persistenceGate(directional.down),
    noData: definition.no_data ?? 'resolve',
    limit: definition.limit ?? null,
    orderBy: definition.order_by ?? null,
    valueColumn: input.valueColumn,
    conditions: input.conditions,
    flags: input.flags,
    retire: input.retire,
  };
}

/**
 * An authored persistence value as a gate: a count is occurrences, a
 * duration parses to milliseconds, absent is one occurrence. Also how the
 * identity variants read `remember`/`forget` (with their own default).
 */
export function persistenceGate(value: AlertPersistence | undefined): AlertPersistenceGate {
  if (value === undefined) {
    return { occurrences: 1 };
  }
  return typeof value === 'number'
    ? { occurrences: value }
    : { durationMs: parseWorkflowDuration(value) };
}

/** The instant the occurrence evaluates at — the window's end, in both spellings the machine needs. */
export interface AlertOccurrence {
  iso: string;
  ms: number;
}
