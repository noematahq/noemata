import type { File } from '@noemata/cwd/file_system';
import { editAuthoredFragments } from '../helpers/authored_fragments.ts';
import { isObject } from '../helpers/authored_json.ts';

export const CASE_LOOKUP_MIGRATION = '2026-11-16-case-lookup';

/** The cases whose input this migration converts. */
const CASES = new Set(['@expr/case', '@block/case']);

/**
 * Converts schema version 15 `@expr/case` and `@block/case` inputs of the form
 * `{ "<key>": { ...cases, "default": … } }` to
 * `{ "lookup": { "from": { "@expr/get": "<key>" }, "cases", "default" } }`.
 *
 * The old form sent a `null` or missing value to the `"false"` case, or to the
 * `"0"` case when there was no `"false"` case. The lookup's `null` result gets
 * a copy of that case. Inputs that already have the `lookup` or `when` form
 * are unchanged.
 */
export function upgradeCaseLookup(file: File, schemaVersion: number): File {
  if (schemaVersion > 15) {
    return file;
  }
  return editAuthoredFragments(file, ({ key, input, path }, set) => {
    if (!CASES.has(key) || !isObject(input)) {
      return;
    }
    const fields = Object.keys(input);
    const field = fields[0]!;
    const authored = input[field];
    if (fields.length !== 1 || !isObject(authored) || isCurrentCase(field, authored)) {
      return;
    }
    const { default: fallback, ...cases } = authored;
    const nullKey = ['false', '0'].find((caseKey) => Object.hasOwn(cases, caseKey));
    set(path, {
      lookup: {
        from: { '@expr/get': field },
        ...(Object.keys(cases).length === 0 ? {} : { cases }),
        ...(nullKey === undefined ? {} : { null: cases[nullKey] }),
        ...(Object.hasOwn(authored, 'default') ? { default: fallback } : {}),
      },
    });
  });
}

/** Whether the single `field` and its `body` already have the `lookup` or `when` form. */
function isCurrentCase(field: string, body: Record<string, unknown>): boolean {
  return field === 'lookup'
    ? isObject(body.from) && Object.keys(body.from).some((key) => key.startsWith('@expr/'))
    : field === 'when' && Array.isArray(body.branches);
}
