import { expect, test } from 'vitest';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import {
  CONTROL_CASES,
  CONTROL_WORKFLOW_NAME,
  CONTROL_WORKFLOW_PATH,
  controlFiles,
} from './control_config.ts';

test('startup controls keep authored workflows and enable exactly the requested owner', () => {
  const files = packFiles();
  const original = JSON.stringify(files);
  const results = CONTROL_CASES.map((name) => {
    const wrapped = controlFiles(files, { name, idleMs: 0 });
    const enabled: string[] = [];
    for (const [path, text] of Object.entries(wrapped)) {
      if (!path.endsWith('.workflows.json')) {
        expect(text).toBe(files[path]);
        continue;
      }
      const source = JSON.parse(files[path]!) as WorkflowsFileDefinition;
      const document = JSON.parse(text) as WorkflowsFileDefinition;
      expect(Object.keys(document.workflows)).toEqual(Object.keys(source.workflows));
      for (const [key, definition] of Object.entries(document.workflows)) {
        expect(definition).toEqual({ ...source.workflows[key], enabled: definition.enabled });
        if (definition.enabled) {
          enabled.push(`${path}#${key}`);
        }
      }
    }
    return { name, enabled };
  });
  expect(results).toEqual(
    CONTROL_CASES.map((name) => ({
      name,
      enabled: name.startsWith('workflow-')
        ? [`${CONTROL_WORKFLOW_PATH}#${CONTROL_WORKFLOW_NAME}`]
        : [],
    })),
  );
  expect(JSON.stringify(files)).toBe(original);
});
