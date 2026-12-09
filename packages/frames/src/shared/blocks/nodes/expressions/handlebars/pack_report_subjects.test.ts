import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { createEmitProjection } from '../../../../effects/emit_batch.ts';
import { planEmit } from '../../../../effects/emit_plan.ts';
import { materializeEmitBatch } from '../../../../effects/emit_records.ts';
import { isEmitLogRecord } from '../../../../effects/trigger_context.ts';

const reports = JSON.parse(
  readFileSync(
    new URL(
      '../../../../../../../../packages/integrations/opentelemetry/frames/reports.workflows.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  workflows: Record<
    string,
    { execute: { steps: Array<{ '@expr/emit'?: { log: { body: { handlebars: string } } } }> } }
  >;
};

it.each(['alert_brief'])('preserves structured subject text in %s', (name) => {
  const template = reports.workflows[name]!.execute.steps[1]!['@expr/emit']!.log.body.handlebars;
  const subject = JSON.stringify([
    ['subject.service.name', 'api&worker'],
    ['subject.type', 'service'],
  ]);
  const plan = planEmit({ log: { body: { handlebars: template } } });
  const child = plan.children[0]!;
  if (!('log' in child) || child.log.body === null || !('columns' in child.log.body)) {
    throw new Error('Expected a handlebars body');
  }
  const values: Record<string, string> = { Subject: subject, Rule: 'rule', Rules: 'related' };
  const table = Table.fromArrays(
    Object.fromEntries(
      Object.entries(child.log.body.columns).map(([key, alias]) => [alias, [values[key] ?? '']]),
    ),
  );
  const identity = {
    runId: 'run',
    stepIndex: 1,
    workflowRef: 'test',
    workflowTitle: 'Test workflow',
    intervalMs: null,
    workflowHash: 'hash',
    workflowFrame: null,
  };
  const { records } = materializeEmitBatch({
    projection: createEmitProjection(plan.children, table, identity, undefined),
  });
  const record = records[0]!;
  if (!isEmitLogRecord(record)) {
    throw new Error('Expected a log record');
  }
  const body = String(record.body);
  expect(body).toContain(`for ${subject}.`);
  expect(body).not.toContain('&quot;');
  expect(body).not.toContain('&amp;');
});
