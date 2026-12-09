import type { JSONPath } from 'jsonc-parser';
import type { File } from '@noemata/cwd/file_system';
import { editAuthoredJSON, isObject, type SetAuthoredProperty } from './authored_json.ts';

/** Visits workflow declarations and template bodies, excluding parameters and literal payloads. */
export function editAuthoredWorkflows(
  file: File,
  visit: (
    entry: Record<string, unknown>,
    path: JSONPath,
    set: SetAuthoredProperty,
    template: boolean,
  ) => void,
): File {
  return editAuthoredJSON(file, (root, set) => {
    if (!isObject(root)) {
      return;
    }
    const definitions = (entries: unknown, path: JSONPath, templates: boolean) => {
      if (!isObject(entries)) {
        return;
      }
      for (const [name, definition] of Object.entries(entries)) {
        let entry = definition;
        let entryPath: JSONPath = [...path, name];
        if (templates && isObject(definition)) {
          if (isObject(definition.partial)) {
            entry = definition.partial.template;
            entryPath = [...entryPath, 'partial', 'template'];
          } else {
            entry = definition.reference;
            entryPath = [...entryPath, 'reference'];
          }
        }
        if (isObject(entry)) {
          visit(entry, entryPath, set, templates);
        }
      }
    };
    if (/\.workflows(?:\.overrides)?\.json$/.test(file.path)) {
      definitions(root.workflows, ['workflows'], false);
    }
    if (isObject(root.templates)) {
      definitions(root.templates.workflows, ['templates', 'workflows'], true);
    }
  });
}
