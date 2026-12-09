export type AlertLevel = 'info' | 'warning' | 'critical';

/** Highest-first ordering used by predicate lowering and the state machine. */
export const ALERT_LEVELS: readonly AlertLevel[] = ['critical', 'warning', 'info'];

/** Numeric ordering used for alert admission and level transitions. */
export const ALERT_LEVEL_RANK = {
  info: 1,
  warning: 2,
  critical: 3,
} as const satisfies Record<AlertLevel, number>;

export type RecordSeverity = 'info' | 'warn' | 'error';

/**
 * OTel log severity emitted for each alert level. The level set and the
 * severity set are deliberately two vocabularies: different values
 * (`critical`/`warning`/`info` versus `error`/`warn`/`info`), different
 * carriers, and a mapping rather than an identity. Also the severity of an
 * extract record classified to a level.
 */
export const ALERT_LEVEL_SEVERITY = {
  info: 'info',
  warning: 'warn',
  critical: 'error',
} as const satisfies Record<AlertLevel, RecordSeverity>;
