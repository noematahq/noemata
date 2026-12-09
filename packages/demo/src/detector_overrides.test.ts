import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('resets the demo changes detectors without component storage settings', () => {
  const document = JSON.parse(
    readFileSync(
      new URL('../frames/@opentelemetry/detectors.workflows.overrides.json', import.meta.url),
      'utf8',
    ),
  ) as {
    workflows: Record<string, { version: number; execute: { changes: Record<string, unknown> } }>;
  };
  expect(
    Object.fromEntries(
      Object.entries(document.workflows).map(([name, workflow]) => [
        name,
        {
          version: workflow.version,
          component_store: workflow.execute.changes.component_store,
          source_retention: workflow.execute.changes.source_retention,
        },
      ]),
    ),
  ).toEqual(
    Object.fromEntries(
      ['service_error_rate_change', 'service_version_latency_step', 'db_latency_change'].map(
        (name) => [name, { version: 2, component_store: undefined, source_retention: undefined }],
      ),
    ),
  );
});
