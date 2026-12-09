export const CHANGE_KINDS = [
  'spike',
  'dip',
  'step',
  'trend',
  'distribution',
  'non_stationary',
] as const;

export type ChangeKind = (typeof CHANGE_KINDS)[number];

export function isChangeKind(value: unknown): value is ChangeKind {
  return typeof value === 'string' && (CHANGE_KINDS as readonly string[]).includes(value);
}
