import type { DetectionKind } from '../detection/detection_runtime_settings.ts';

export const DETECTION_ATTRIBUTES = {
  kind: 'noemata.detection.kind',
  name: 'noemata.detection.name',
  instance: 'noemata.detection.instance',
  /** Group values encoded as text; `~` for an ungrouped detector. */
  key: 'noemata.detection.key',
  /** Group names and values formatted for display; absent for an ungrouped detector. */
  label: 'noemata.detection.label',
  group: 'noemata.detection.group',
} as const;

export const DETECTION_ALERT_ATTRIBUTES = {
  transition: 'noemata.alert.transition',
  state: 'noemata.alert.state',
  level: 'noemata.alert.level',
  previous_level: 'noemata.alert.previous_level',
  evaluated_level: 'noemata.alert.evaluated_level',
  evaluated_levels: 'noemata.alert.evaluated_levels',
  fired_at: 'noemata.alert.fired_at',
  /** Occurrence when the instance entered the level reported by the gauge point. */
  level_since: 'noemata.alert.level_since',
  condition: 'noemata.alert.condition',
  /** Why a `retired` transition closed the instance: `version`, `disabled`, or `deleted`. */
  reason: 'noemata.alert.reason',
} as const;

export const RECOMMENDATION_ATTRIBUTES = {
  name: 'noemata.recommendation.name',
  title: 'noemata.recommendation.title',
  body: 'noemata.recommendation.body',
} as const;

export const DETECTOR_ATTRIBUTE_PREFIXES = {
  extract: 'noemata.extract',
  threshold: 'noemata.threshold',
  burn_rate: 'noemata.burn_rate',
  appears: 'noemata.appears',
  disappears: 'noemata.disappears',
  changes: 'noemata.changes',
  value_change: 'noemata.value_change',
} as const satisfies Record<DetectionKind, string>;

/** Build a detector-specific attribute name. */
export function detectorAttributeName(kind: DetectionKind, field: string): string {
  return `${DETECTOR_ATTRIBUTE_PREFIXES[kind]}.${field}`;
}
