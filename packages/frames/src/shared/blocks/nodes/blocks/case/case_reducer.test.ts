import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/case', () => {
  test('renders the matching case block', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('status', new BehaviorSubject('ok'));

    const snapshot = await renderAndSettle(engine, {
      '@block/case': {
        lookup: {
          from: { '@expr/get': 'status' },
          cases: { ok: { '@block/text': 'Healthy' }, error: { '@block/text': 'Down' } },
          default: { '@block/text': 'Unknown' },
        },
      },
    });

    expect(snapshot.root!.type).toBe('@element/text');
    expect(snapshot.root!.props).toMatchObject({ text: 'Healthy' });
    engine.dispose();
  });

  test('falls back to the default case block', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('status', new BehaviorSubject('missing'));

    const snapshot = await renderAndSettle(engine, {
      '@block/case': {
        lookup: {
          from: { '@expr/get': 'status' },
          cases: { ok: { '@block/text': 'Healthy' } },
          default: { '@block/text': 'Unknown' },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ text: 'Unknown' });
    engine.dispose();
  });

  test('reactively switches the rendered block on binding change', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('status', new BehaviorSubject('ok'));

    await renderAndSettle(engine, {
      '@block/case': {
        lookup: {
          from: { '@expr/get': 'status' },
          cases: { ok: { '@block/text': 'Healthy' }, error: { '@block/text': 'Down' } },
        },
      },
    });

    engine.getRootContext().setBindingValue('status', 'error');
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props).toMatchObject({ text: 'Down' });
    engine.dispose();
  });

  test('renders the `empty` branch for a table without rows and an empty array state', async () => {
    const render = async (value: unknown) => {
      const engine = await createTestEngine();
      engine.getRootContext().set('visible', new BehaviorSubject(value));
      const snapshot = await renderAndSettle(engine, {
        '@block/case': {
          when: {
            from: { '@expr/get': 'visible' },
            branches: [{ is: { empty: {} }, then: { '@block/text': 'No measures match' } }],
            else: { '@block/text': 'Measures' },
          },
        },
      });
      engine.dispose();
      return snapshot.root?.props?.text;
    };

    expect({
      emptyTable: await render(Table.fromArrays({ Measure: [], Unit: [] })),
      table: await render(Table.fromArrays({ Measure: ['a', 'b'], Unit: ['s', 'B'] })),
      emptyArray: await render([]),
      array: await render(['a', 'b']),
    }).toEqual({
      emptyTable: 'No measures match',
      table: 'Measures',
      emptyArray: 'No measures match',
      array: 'Measures',
    });
  });
});
