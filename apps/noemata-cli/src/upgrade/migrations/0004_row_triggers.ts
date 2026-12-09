import type { JSONPath } from 'jsonc-parser';
import type { File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { editAuthoredFragments } from '../helpers/authored_fragments.ts';
import { isObject } from '../helpers/authored_json.ts';

export const ROW_TRIGGERS_MIGRATION = '2026-10-26-row-triggers';

/** Moves legacy row interactions into the trigger field of their owning block. */
export function upgradeRowTriggers(file: File, schemaVersion: number): File {
  // Version 6 introduced row triggers; newer schemas use link for panel titles.
  if (schemaVersion >= 6) {
    return file;
  }
  return editAuthoredFragments(file, ({ key, input, path }, set) => {
    const move = (value: unknown, path: JSONPath, target: string) => {
      if (!isObject(value)) {
        return;
      }
      const arms = ['click', 'link'].filter((key) => Object.hasOwn(value, key));
      if (arms.length === 0) {
        return;
      }
      if (arms.length !== 1 || Object.hasOwn(value, target)) {
        throw new AuthoredFileError(
          file,
          path,
          `conflicting interactions; choose one ${target} before upgrading.`,
        );
      }
      const arm = arms[0]!;
      const interaction = value[arm];
      set([...path, arm], undefined);
      set([...path, target], { [arm]: interaction });
    };
    if (key === '@block/table' || key === '@block/workflows') {
      move(input, path, 'row_trigger');
    } else if (key === '@block/waffle') {
      move(input, path, 'cell_trigger');
    } else if (key === '@block/timeline' && isObject(input)) {
      move(input.rail, [...path, 'rail'], 'event_trigger');
      move(input.tall, [...path, 'tall'], 'event_trigger');
      if (isObject(input.rail)) {
        move(input.rail.labels, [...path, 'rail', 'labels'], 'trigger');
      }
    }
  });
}
