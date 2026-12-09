/** Columns used by the alert evaluator before detector-specific emission. */
export const ALERT_ATTRIBUTES = {
  level: 'alert.level',
  previousLevel: 'alert.previous_level',
  label: 'alert.label',
  value: 'alert.value',
  firedAt: 'alert.fired_at',
  values: 'alert.values',
  evaluatedLevels: 'alert.evaluated_levels',
  evaluatedLevel: 'alert.evaluated_level',
  condition: 'alert.condition',
  reason: 'alert.reason',
} as const;

export type AlertConditionValues<T> =
  { comparator: Readonly<Record<string, T>> } | { predicate: T };

export function alertConditionAttributes<T>(condition: AlertConditionValues<T>): Record<string, T> {
  if ('predicate' in condition) {
    return { [ALERT_ATTRIBUTES.condition]: condition.predicate };
  }
  return Object.fromEntries(
    Object.entries(condition.comparator).map(([op, value]) => [
      `${ALERT_ATTRIBUTES.condition}.${op}`,
      value,
    ]),
  );
}
