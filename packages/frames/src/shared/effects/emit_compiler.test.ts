import { describe, expect, test } from 'vitest';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { evaluateRunBothWays } from '../workflows/runtime/testing/evaluate_run_both_ways.ts';

const engine = createMockDBEngine({});

function emit(from: unknown): Expression {
  return {
    '@expr/emit': [
      { '@expr/data_table': { '@expr/literal': from } },
      {
        log: {
          event_name: 'acme.breach',
          attributes: { 'alert.subject.service.name': { sql: 'service' } },
        },
      },
    ],
  } as unknown as Expression;
}

describe('@expr/emit evaluation', () => {
  test('evaluate() gives the stream value and sends one batch per read', async () => {
    const { outcome, reads } = await evaluateRunBothWays({
      expression: emit([{ service: 'checkout' }, { service: 'cart' }]),
      engine,
      serialize: (value) => (value as { toRecords(): unknown }).toRecords(),
    });
    const [streamed, evaluated] = reads.map(({ emits }) => emits);
    expect({
      outcome,
      same: evaluated,
      events: streamed!.map((records) =>
        records.map((record) => ('eventName' in record ? record.eventName : null)),
      ),
    }).toEqual({
      outcome: { value: [{ service: 'checkout' }, { service: 'cart' }] },
      same: streamed,
      events: [['acme.breach', 'acme.breach']],
    });
  });

  test('evaluate() fails like the stream and sends nothing', async () => {
    const { outcome, reads } = await evaluateRunBothWays({
      expression: {
        '@expr/emit': [{ '@expr/literal': 'not a table' }, { log: {} }],
      } as unknown as Expression,
      engine,
    });
    expect({ failed: 'error' in outcome, emits: reads.map(({ emits }) => emits) }).toEqual({
      failed: true,
      emits: [[], []],
    });
  });
});
