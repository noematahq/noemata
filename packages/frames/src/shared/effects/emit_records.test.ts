import { describe, expect, it } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { createEmitProjection, type EmitIdentity } from './emit_batch.ts';
import type { EmitChildPlan, PlannedValue } from './emit_plan.ts';
import { materializeEmitBatch } from './emit_records.ts';

const identity: EmitIdentity = {
  runId: 'run-1',
  stepIndex: 0,
  workflowRef: 'workflows/checkout',
  workflowTitle: 'Checkout',
  intervalMs: 60_000,
  workflowHash: 'hash',
  workflowFrame: null,
};

function logChild(attributes: Record<string, PlannedValue>): EmitChildPlan {
  return {
    log: {
      eventName: 'checkout.alert',
      severity: 'warn',
      severityValue: null,
      body: { alias: 'body' },
      idAlias: null,
      time: null,
      whereAlias: 'matches',
      attributes,
      resources: null,
    },
  };
}

function materialize(child: EmitChildPlan, projected: Table) {
  return materializeEmitBatch({
    projection: createEmitProjection([child], projected, identity, { start: 0, end: 60_000 }),
  });
}

/** A table whose `payload` column decodes as JSON, with text that fails to parse on row 1. */
function projectedTable(matches: boolean[]): Table {
  const table = Table.fromArrays({
    matches,
    body: ['first', 'second', 'third'],
    service: ['checkout', 'cart', 'payment'],
    payload: ['{"attempt":1}', 'not json', '{"attempt":3}'],
  });
  return Table.fromArrow(table.toArrow(), undefined, { payload: { codec: 'json' } });
}

describe('materializeEmitBatch', () => {
  it('returns no records and reads no attribute column when no row matches', () => {
    const child = logChild({
      service: { alias: 'service' },
      missing: { alias: 'not_projected' },
    });

    expect(materialize(child, projectedTable([false, false, false]))).toEqual({
      records: [],
      failures: [],
    });
  });

  it('reads only the matching rows of each column', () => {
    const child = logChild({ service: { alias: 'service' }, payload: { alias: 'payload' } });

    const { records, failures } = materialize(child, projectedTable([true, false, true]));

    expect(failures).toEqual([]);
    expect(
      records.map((record) => ('body' in record ? [record.body, record.attributes] : null)),
    ).toEqual([
      ['first', { service: 'checkout', payload: { attempt: 1 } }],
      ['third', { service: 'payment', payload: { attempt: 3 } }],
    ]);
  });

  it('fails the projection when a matching row cannot be read', () => {
    const child = logChild({ payload: { alias: 'payload' } });

    const { records, failures } = materialize(child, projectedTable([false, true, false]));

    expect({ records, failures: failures.map((failure) => failure.message) }).toEqual({
      records: [],
      failures: [expect.stringContaining('checkout.alert')],
    });
  });
});
