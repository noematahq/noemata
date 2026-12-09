import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';

export const CONTROL_CASES = [
  'modules',
  'documents',
  'catalog-disabled',
  'workflow-ready',
  'workflow-once',
  'workflow-ten',
  'pages-once',
  'pages-three',
] as const;
export interface ControlConfig {
  name: (typeof CONTROL_CASES)[number];
  idleMs: number;
}
export const CONTROL_WORKFLOW_PATH = '@frames/@opentelemetry/detectors.workflows.json';
export const CONTROL_WORKFLOW_NAME = 'service_error_rate';

/** Keeps authored workflows present, enabling only the selected workflow control. */
export function controlFiles(files: Record<string, string>, control: ControlConfig) {
  return Object.fromEntries(
    Object.entries(files).map(([path, text]) => {
      if (!path.endsWith('.workflows.json')) {
        return [path, text];
      }
      const document = JSON.parse(text) as WorkflowsFileDefinition;
      return [
        path,
        JSON.stringify({
          ...document,
          workflows: Object.fromEntries(
            Object.entries(document.workflows).map(([name, definition]) => [
              name,
              {
                ...definition,
                enabled:
                  control.name.startsWith('workflow-') &&
                  path === CONTROL_WORKFLOW_PATH &&
                  name === CONTROL_WORKFLOW_NAME,
              },
            ]),
          ),
        }),
      ];
    }),
  );
}
