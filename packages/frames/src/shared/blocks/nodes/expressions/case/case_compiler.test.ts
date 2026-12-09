import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { float64 } from '@uwdata/flechette';
import { Row } from '@noemata/table/row.ts';
import { Table } from '@noemata/table/table.ts';
import type { ExprCaseInput } from '@noemata/frames-schema/blocks/nodes/expressions/case/case_schema.ts';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { registerProbeExpression } from '../../testing/probe_expression.ts';

describe('@expr/case', () => {
  test('selects a matching case', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('status', new BehaviorSubject('ok'));

    const snapshot = await renderAndSettle(
      engine,
      block({
        '@block/text': {
          text: expr({
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'status' },
                cases: { ok: 'green' as any, error: 'red' as any },
                default: 'gray' as any,
              },
            },
          }),
        },
      }),
    );

    expect(snapshot.root?.props).toMatchObject({ text: 'green' });
    engine.dispose();
  });

  test('falls back to default when no case matches', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('status', new BehaviorSubject('unknown'));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'status' },
              cases: { ok: 'green', error: 'red' },
              default: 'gray',
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: 'gray' });
    engine.dispose();
  });

  test('returns undefined when no case matches and no default', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('status', new BehaviorSubject('unknown'));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: { from: { '@expr/get': 'status' }, cases: { ok: 'green', error: 'red' } },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: '' });
    engine.dispose();
  });

  test('reactively switches on binding change', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('status', new BehaviorSubject('ok'));

    await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'status' },
              cases: { ok: 'green', error: 'red' },
              default: 'gray',
            },
          },
        },
      },
    });

    engine.getRootContext().setBindingValue('status', 'error');
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();
    expect(snapshot.root?.props).toMatchObject({ text: 'red' });

    engine.dispose();
  });

  test('compiles expression branches', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('mode', new BehaviorSubject('template'));
    engine.getRootContext().set('name', new BehaviorSubject('Alice'));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'mode' },
              cases: {
                template: { '@expr/handlebars': 'Hello, {{name}}!' },
                literal: { '@expr/literal': 'static' },
              },
              default: 'fallback',
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: 'Hello, Alice!' });
    engine.dispose();
  });

  test('resolves the discriminant through an @expr/context overlay', async () => {
    // Regression: `@expr/case` previously read the ambient context, so an
    // `@expr/context` row field was missing even though the result compiled
    // with the overlay.
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/context': {
            extend: { status: { '@expr/literal': 'error' } },
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'status' },
                cases: { ok: 'green', error: 'red' },
                default: 'gray',
              },
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: 'red' });
    engine.dispose();
  });

  test('matches against boolean triggers', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('active', new BehaviorSubject(true));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'active' },
              cases: { true: 'Active', false: 'Inactive' },
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: 'Active' });
    engine.dispose();
  });

  test('matches against number triggers', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('count', new BehaviorSubject(1));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'count' },
              cases: { '1': 'One', '2': 'Two' },
              default: 'Many',
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: 'One' });
    engine.dispose();
  });

  test('matches a numeric boolean (ClickHouse UInt8 1) against a true case', async () => {
    // ClickHouse predicate columns (e.g. `IsActive`) arrive as `UInt8` 0/1,
    // not JS booleans, but frames key their cases on 'true'/'false'.
    const engine = await createTestEngine();
    engine.getRootContext().set('isActive', new BehaviorSubject(1));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'isActive' },
              cases: { true: 'Active' },
              default: 'Idle',
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: 'Active' });
    engine.dispose();
  });

  test('a discriminant naming an Object.prototype member falls back to default', async () => {
    // A user-supplied `url_state` key can name an inherited member. A lookup
    // with `in` or plain property access would select that member and fail the
    // block render when `switchAll` receives it as a function.
    const engine = await createTestEngine();
    engine.getRootContext().set('status', new BehaviorSubject('toString'));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: { from: { '@expr/get': 'status' }, cases: { ok: 'green' }, default: 'gray' },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: 'gray' });
    engine.dispose();
  });

  test('a discriminant naming a prototype member with no default resolves empty', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('status', new BehaviorSubject('constructor'));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': { lookup: { from: { '@expr/get': 'status' }, cases: { ok: 'green' } } },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: '' });
    engine.dispose();
  });

  test('matches a numeric boolean (ClickHouse UInt8 0) against a false case', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('isActive', new BehaviorSubject(0));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: { from: { '@expr/get': 'isActive' }, cases: { true: 'Active', false: 'Idle' } },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: 'Idle' });
    engine.dispose();
  });
  test.each([
    ['0', 'Other'],
    ['1', 'Other'],
    ['true', 'True'],
  ])('a string %j matches only its own text', async (value, expected) => {
    const engine = await createTestEngine();
    engine.getRootContext().set('flag', new BehaviorSubject(value));

    const snapshot = await renderAndSettle(engine, {
      '@block/text': {
        text: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'flag' },
              cases: { false: 'False', true: 'True' },
              default: 'Other',
            },
          },
        },
      },
    });

    expect(snapshot.root?.props).toMatchObject({ text: expected });
    engine.dispose();
  });
});

describe('@expr/case instance', () => {
  test('a changed branch does not re-create or re-subscribe the selected one', async () => {
    const { env, context, registry } = await createInstanceEnv(['@expr/case', '@expr/get']);
    const log = await registerProbeExpression(registry);
    context.set('mode', new BehaviorSubject<unknown>('a'));
    const instance = env.create('@expr/case');
    const selected = { '@expr/probe': 'a' };
    instance.next({
      lookup: { from: { '@expr/get': 'mode' }, cases: { a: selected, b: { '@expr/probe': 'b' } } },
    });
    const received: unknown[] = [];
    const subscription = instance.output$.subscribe((value) => received.push(value));
    instance.next({
      lookup: { from: { '@expr/get': 'mode' }, cases: { a: selected, b: { '@expr/probe': 'c' } } },
    });
    instance.next({
      lookup: {
        from: { '@expr/get': 'mode' },
        cases: { a: selected, b: { '@expr/probe': 'c' } },
        default: 'none',
      },
    });
    context.setBindingValue('mode', 'b');

    expect({ received, ...log }).toEqual({
      received: ['a', 'c'],
      created: { a: 1, b: 1, c: 2 },
      subscribed: { a: 1, c: 1 },
    });
    subscription.unsubscribe();
    instance.dispose();
  });
});

/** The first output of an `@expr/case` instance for `input`, with `values` bound in context. */
async function evaluateCase(
  input: ExprCaseInput,
  values: Record<string, unknown>,
): Promise<unknown> {
  const { env, context } = await createInstanceEnv(['@expr/case', '@expr/get']);
  for (const [key, value] of Object.entries(values)) {
    context.set(key, new BehaviorSubject(value));
  }
  const instance = env.create('@expr/case');
  try {
    instance.next(input);
    return await firstValueFrom(instance.output$);
  } finally {
    instance.dispose();
  }
}

const lookupOf = (key: string): ExprCaseInput => ({
  lookup: { from: { '@expr/get': key }, cases: { a: 'A', default: 'D' }, default: 'fallback' },
});

describe('@expr/case values', () => {
  test('matches the cell of a one-cell row or table, and falls back for no value or null', async () => {
    const values = {
      row: new Row(Table.fromArrays({ v: ['a'] }), 0),
      table: Table.fromArrays({ v: ['default'] }),
      empty: Table.fromArrays({ v: [] }),
      nothing: null,
    };
    const results = Object.fromEntries(
      await Promise.all(
        Object.keys(values).map(async (key) => [key, await evaluateCase(lookupOf(key), values)]),
      ),
    );
    expect(results).toEqual({ row: 'A', table: 'D', empty: 'fallback', nothing: 'fallback' });
  });

  test('matches single-item arrays and uses the fallback for empty arrays', async () => {
    const values = {
      // `@expr/get` returns an empty array for a column of a table without rows.
      column: Table.fromArrays({ v: [] as string[] }),
      strings: ['a'],
      numbers: new Float64Array([1]),
      none: [],
    };
    const keys = { column: 'column.v', strings: 'strings', numbers: 'numbers', none: 'none' };
    const input = (key: string): ExprCaseInput => ({
      lookup: { from: { '@expr/get': key }, cases: { a: 'A', 1: 'one' }, default: 'fallback' },
    });
    const results = Object.fromEntries(
      await Promise.all(
        Object.entries(keys).map(async ([name, key]) => [
          name,
          await evaluateCase(input(key), values),
        ]),
      ),
    );
    expect(results).toEqual({
      column: 'fallback',
      strings: 'A',
      numbers: 'one',
      none: 'fallback',
    });
  });

  test('selects `null` for no value, and `default` for an unmatched value', async () => {
    const input: ExprCaseInput = {
      lookup: { from: { '@expr/get': 'v' }, cases: { a: 'A' }, null: 'none', default: 'other' },
    };
    const results = await Promise.all(
      [null, Table.fromArrays({ v: [] }), 'b', 'a'].map((v) => evaluateCase(input, { v })),
    );
    expect(results).toEqual(['none', 'none', 'other', 'A']);
  });

  test('fails for a table with several rows or columns', async () => {
    const values = {
      rows: Table.fromArrays({ v: ['a', 'b'] }),
      columns: Table.fromArrays({ v: ['a'], w: ['b'] }),
      items: ['a', 'b'],
      object: { v: 'a' },
    };
    const errors = Object.fromEntries(
      await Promise.all(
        Object.keys(values).map(async (key) => [
          key,
          await evaluateCase(lookupOf(key), values).then(
            () => 'resolved',
            (error: unknown) => (error instanceof Error ? error.message : String(error)),
          ),
        ]),
      ),
    );
    expect(errors).toEqual({
      rows: expect.stringContaining('expected a table with at most one row, got 2'),
      columns: expect.stringContaining('expected a table with one column, got 2 columns'),
      items: expect.stringContaining('expected at most one item, got 2'),
      object: expect.stringContaining('expected a scalar'),
    });
  });
});

describe('@expr/case when', () => {
  const when: ExprCaseInput = {
    when: {
      from: { '@expr/get': 'cluster' },
      branches: [
        { is: { null: {} }, then: 'local' },
        { is: { in: ['a', 'b'] }, then: 'listed' },
        { from: { '@expr/get': 'replicas' }, is: { not: { equals: 1 } }, then: 'replicated' },
        { is: { all: [{ not: { null: {} } }, { any: [{ equals: true }] }] }, then: 'true' },
      ],
      else: 'other',
    },
  };

  test('selects the first branch whose condition holds, else `else`', async () => {
    const cases = {
      null: { cluster: null, replicas: 1 },
      listed: { cluster: 'b', replicas: 3 },
      replicated: { cluster: 'c', replicas: 3 },
      numericTrue: { cluster: 1, replicas: 1 },
      other: { cluster: 'c', replicas: 1 },
    };
    const results = Object.fromEntries(
      await Promise.all(
        Object.entries(cases).map(async ([name, values]) => [
          name,
          await evaluateCase(when, values),
        ]),
      ),
    );
    expect(results).toEqual({
      null: 'local',
      listed: 'listed',
      replicated: 'replicated',
      numericTrue: 'true',
      other: 'other',
    });
  });

  test('fails for a branch without a `from` when the case has none', async () => {
    await expect(
      evaluateCase({ when: { branches: [{ is: { null: {} }, then: 'x' }] } }, {}),
    ).rejects.toThrow(/branch 0 has no `from`/);
  });
});

describe('@expr/case empty', () => {
  const empty: ExprCaseInput = {
    when: {
      from: { '@expr/get': 'v' },
      branches: [{ is: { empty: {} }, then: 'empty' }],
      else: 'present',
    },
  };

  test('holds for no value, an empty string, an empty table or array, and an empty single cell', async () => {
    const values = {
      missing: undefined,
      null: null,
      emptyString: '',
      emptyTable: Table.fromArrays({ v: [], w: [] }),
      emptyArray: [],
      emptyTypedArray: new Float64Array(0),
      nullCell: Table.fromArrays({ v: [null] }),
      emptyStringCell: new Row(Table.fromArrays({ v: [''] }), 0),
      zero: 0,
      false: false,
      text: 'a',
      table: Table.fromArrays({ v: ['a', 'b'], w: [1, 2] }),
      tableRowWithNull: Table.fromArrays({ v: [null], w: [null] }),
      array: [[], 1],
      typedArray: new Float64Array([0]),
      row: new Row(Table.fromArrays({ v: ['a'], w: ['b'] }), 0),
      zeroCell: new Row(Table.fromArrays({ v: [0] }), 0),
    };
    const results = Object.fromEntries(
      await Promise.all(
        Object.entries(values).map(async ([name, v]) => [name, await evaluateCase(empty, { v })]),
      ),
    );
    expect(results).toEqual({
      missing: 'empty',
      null: 'empty',
      emptyString: 'empty',
      emptyTable: 'empty',
      emptyArray: 'empty',
      emptyTypedArray: 'empty',
      nullCell: 'empty',
      emptyStringCell: 'empty',
      zero: 'present',
      false: 'present',
      text: 'present',
      table: 'present',
      tableRowWithNull: 'present',
      array: 'present',
      typedArray: 'present',
      row: 'present',
      zeroCell: 'present',
    });
  });

  test('holds for a numeric column without rows read with `@expr/get`', async () => {
    const input = (rows: number[]): Promise<unknown> =>
      evaluateCase(
        {
          when: {
            from: { '@expr/get': { from: { '@expr/get': 't' }, path: 'n' } },
            branches: [{ is: { empty: {} }, then: 'empty' }],
            else: 'present',
          },
        },
        { t: Table.fromArrays({ n: rows, m: rows }, { types: { n: float64(), m: float64() } }) },
      );
    expect(await Promise.all([input([]), input([1, 2])])).toEqual(['empty', 'present']);
  });

  test('reads the scalar value only for the conditions that compare it', async () => {
    const input: ExprCaseInput = {
      when: {
        from: { '@expr/get': 'v' },
        branches: [
          { is: { any: [{ empty: {} }, { equals: 'a' }] }, then: 'empty or a' },
          { is: { equals: 'b' }, then: 'b' },
        ],
        else: 'other',
      },
    };
    const results = await Promise.all(
      [[], Table.fromArrays({ v: [] }), 'a', 'b', Table.fromArrays({ v: ['b'] })].map((v) =>
        evaluateCase(input, { v }),
      ),
    );
    expect(results).toEqual(['empty or a', 'empty or a', 'empty or a', 'b', 'b']);
    await expect(evaluateCase(input, { v: [1, 2] })).rejects.toThrow(
      /expected at most one item, got 2/,
    );
  });

  test('fails for an object that is not a table, row, or array', async () => {
    await expect(evaluateCase(empty, { v: { a: 1 } })).rejects.toThrow(
      /`empty` expected a scalar, an array, a row, or a table/,
    );
  });
});
