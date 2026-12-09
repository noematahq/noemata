import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';

/**
 * The verdict columns a detection appends to its output — shared vocabulary
 * across variants, so an emit's `where: "level = 'critical'"` reads the same
 * whether the extract classification stamped the level or the alert machine
 * holds it.
 */

/**
 * The winning level per row: the extract classification's per-row verdict,
 * or the alert machine's held level; `null` when no configured condition
 * holds.
 */
export const DETECTION_LEVEL_COLUMN = 'level';

/**
 * The row's lifecycle transition this occurrence (`fired`, `escalated`,
 * `de-escalated`, `resolved`, `retired`), `null` when its instance did not transition.
 * Appended by the alert machine only — an emit's `where: "kind IS NOT NULL"`
 * selects transition rows.
 */
export const DETECTION_KIND_COLUMN = 'kind';

/**
 * The output columns every variant reserves beside its group dimensions:
 * the verdict columns and the record-shaped aliases an emit reads.
 */
export const DETECTION_RESERVED_OUTPUT_COLUMNS: readonly string[] = [
  DETECTION_LEVEL_COLUMN,
  DETECTION_KIND_COLUMN,
  'has_data',
  'severity',
  'detection_kind',
  'alert_transition',
];

/**
 * Reject a group dimension named like a column the variant generates beside
 * it, which would shadow it on the output. `subject` opens the message, e.g.
 * `"a changes detection's"`.
 */
export function validateGroupNames(
  names: readonly string[],
  reserved: { columns: Iterable<string>; prefixes?: readonly string[] },
  subject: string,
): void {
  const columns = new Set(reserved.columns);
  const prefixes = reserved.prefixes ?? [];
  for (const name of names) {
    if (columns.has(name) || prefixes.some((prefix) => name.startsWith(prefix))) {
      throw new DetectionConfigError(
        `${subject} group_by dimension may not be named "${name}"; the name is reserved for a generated column.`,
      );
    }
  }
}
