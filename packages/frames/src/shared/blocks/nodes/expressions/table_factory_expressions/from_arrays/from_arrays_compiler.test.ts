import { Type } from '@uwdata/flechette';
import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { createTestEngine, renderAndSettle } from '../../../testing/create_test_engine.ts';
import {
  evaluateTableFactory,
  serializeTable,
  tableProbe,
} from '../table_factory_expression_test_util.ts';

describe('@expr/from_arrays', () => {
  test('infers column types', async () => {
    const table = await evaluateTableFactory({
      '@expr/from_arrays': { foo: ['a', 'b'], bar: [0, null] },
    });
    expect({
      rows: serializeTable(table),
      types: table.toArrow().schema.fields.map((field) => field.type.typeId),
    }).toEqual({
      rows: [
        { foo: 'a', bar: 0 },
        { foo: 'b', bar: null },
      ],
      types: [Type.Utf8, Type.Int],
    });
  });

  test('accepts an Expressible input', async () => {
    const capture: { table?: Table } = {};
    const engine = await createTestEngine({ '@block/probe': tableProbe(capture) });
    engine.getRootContext().set('arrays', new BehaviorSubject({ foo: [1, 2] }));
    await renderAndSettle(engine, {
      '@block/context': {
        extend: { result: { '@expr/from_arrays': { '@expr/get_context': 'arrays' } } },
        block: { '@block/probe': {} },
      },
    });
    expect(serializeTable(capture.table)).toEqual([{ foo: 1 }, { foo: 2 }]);
    engine.dispose();
  });
});
