import type { JSONPath } from 'jsonc-parser';
import type { File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../../helpers/authored_file_error.ts';
import { editAuthoredWorkflows } from '../../helpers/authored_workflows.ts';
import { editAuthoredFragments } from '../../helpers/authored_fragments.ts';
import { isObject, type SetAuthoredProperty } from '../../helpers/authored_json.ts';

export const FRAME_VOCABULARY_MIGRATION = '2026-10-27-frame-vocabulary';

/** Renames fields in frame references, link targets, detections, and resource-analysis inputs. */
export function upgradeFrameVocabulary(file: File): File {
  const rename = (
    set: SetAuthoredProperty,
    value: unknown,
    path: JSONPath,
    from: string,
    to: string,
  ) => {
    if (!isObject(value) || !Object.hasOwn(value, from)) {
      return;
    }
    if (Object.hasOwn(value, to)) {
      throw new AuthoredFileError(
        file,
        path,
        `both ${from} and ${to} are present. Choose the intended ${to} before upgrading.`,
      );
    }
    set([...path, to], value[from]);
    set([...path, from], undefined);
  };
  const result = editAuthoredFragments(file, ({ key, input, path }, set) => {
    if (!isObject(input)) {
      return;
    }
    const reference = (value: unknown, path: JSONPath) => {
      rename(set, value, path, 'id', 'route');
      rename(set, value, path, 'instance_id', 'frame_id');
    };
    const link = (value: unknown, path: JSONPath) => {
      if (!isObject(value)) {
        return;
      }
      for (const [from, to, field] of [
        ['frame', 'route', 'route'],
        ['frame_instance', 'frame_id', 'frame_id'],
      ] as const) {
        rename(set, value[from], [...path, from], 'id', field);
        rename(set, value, path, from, to);
      }
    };
    const trigger = (value: unknown, path: JSONPath) => {
      if (isObject(value)) {
        link(value.link, [...path, 'link']);
      }
    };
    if (key === '@block/frame') {
      reference(input, path);
    } else if (key === '@block/context') {
      reference(input.frame, [...path, 'frame']);
    } else if (key === '@block/link') {
      link(input, path);
    } else if (key === '@block/tabs' && isObject(input.links) && Array.isArray(input.links.items)) {
      input.links.items.forEach((item, index) => link(item, [...path, 'links', 'items', index]));
    }
    if (key.startsWith('@block/')) {
      // Panel titles share the link field across panel-capable blocks.
      link(input.link, [...path, 'link']);
    }
    if (key === '@block/table' || key === '@block/workflows') {
      trigger(input.row_trigger, [...path, 'row_trigger']);
    } else if (key === '@block/waffle') {
      trigger(input.cell_trigger, [...path, 'cell_trigger']);
    } else if (key === '@block/timeline') {
      for (const arm of ['rail', 'tall']) {
        const value = input[arm];
        if (isObject(value)) {
          trigger(value.event_trigger, [...path, arm, 'event_trigger']);
          if (arm === 'rail' && isObject(value.labels)) {
            trigger(value.labels.trigger, [...path, arm, 'labels', 'trigger']);
          }
        }
      }
    } else if (key === '@expr/command' && isObject(input['resource/analyze'])) {
      const options = input['resource/analyze'];
      for (const [field, renames] of [
        ['resources', [['host', 'frame_id']]],
        [
          'query_executions',
          [
            ['route_instance_id', 'frame_id'],
            ['frame_route_instance_id', 'query_frame_id'],
          ],
        ],
      ] as const) {
        const entries = options[field];
        if (Array.isArray(entries)) {
          entries.forEach((entry, index) => {
            for (const [from, to] of renames) {
              rename(set, entry, [...path, 'resource/analyze', field, index], from, to);
            }
          });
        }
      }
    }
  });
  return editAuthoredWorkflows(result, (entry, path, set) => {
    if (!isObject(entry.execute)) {
      return;
    }
    const wrapped = isObject(entry.execute.detect);
    const detect = wrapped ? entry.execute.detect : entry.execute;
    if (!isObject(detect)) {
      return;
    }
    for (const kind of [
      'extract',
      'threshold',
      'appears',
      'disappears',
      'value_change',
      'changes',
      'burn_rate',
    ]) {
      rename(
        set,
        detect[kind],
        [...path, 'execute', ...(wrapped ? ['detect'] : []), kind],
        'observed_frame',
        'observed_route',
      );
    }
  });
}
