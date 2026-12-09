import { of, Subject } from 'rxjs';
import { describe, expect, onTestFinished, test } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { Table } from '@noemata/table/table.ts';
import type { Column } from '@noemata/table/column.ts';
import { probe, PROBE_BLOCKS, readProbeValue } from '../../runner/probe_block.ts';
import { createTestEngine, renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useCompiler } from './hooks/use_compiler.ts';
import { useObservable } from './hooks/use_observable.ts';
import { useReadableContext } from './hooks/use_readable_context.ts';
import type { AbstractElement } from './node.ts';
import { elementResult, type Reducer } from './reducer.ts';

/** `@block/rows`: renders the rows of the table its `value` expression evaluates to. */
const rowsReducer: Reducer<Record<string, unknown>> = {
  reduce(props) {
    const context = useReadableContext();
    const table = useAsyncValue(
      useObservable(useCompiler()('value', props['value'] as Expression, context)),
    ) as Table;
    return elementResult({
      '@element/rows': { rows: [...table].map((row) => ({ ...row })) },
    } as unknown as AbstractElement);
  },
};

describe('Engine with a changed root input', () => {
  test('renders a changed CEL expression after its replacement source emits', async () => {
    const engine = await createTestEngine(PROBE_BLOCKS);
    onTestFinished(() => engine.dispose());
    const first = await renderAndSettle(
      engine,
      probe({
        '@expr/cel': {
          from: { '@expr/raw': of(Table.fromDocuments([{ x: 1 }])) },
          expression: 'x + 1',
        },
      }),
    );
    expect([...readProbeValue<Column>(first).toArrow()]).toEqual([2]);

    const source$ = new Subject<Table>();
    engine.render(probe({ '@expr/cel': { from: { '@expr/raw': source$ }, expression: 'y + 1' } }));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const pending = engine.buildSnapshot();
    source$.next(Table.fromDocuments([{ y: 2 }]));
    await engine.waitUntilSettled();
    const resolved = engine.buildSnapshot();

    expect({
      pending: {
        errors: pending.errorCount,
        values: [...readProbeValue<Column>(pending).toArrow()],
      },
      resolved: {
        errors: resolved.errorCount,
        values: [...readProbeValue<Column>(resolved).toArrow()],
      },
    }).toEqual({
      pending: { errors: 0, values: [2] },
      resolved: { errors: 0, values: [3] },
    });
  });

  test('renders a derived table computed from the new source only', async () => {
    const engine = await createTestEngine({ '@block/rows': rowsReducer });
    const render = (documents: Record<string, unknown>[]) =>
      engine.render({
        '@block/rows': {
          value: {
            '@expr/derive': {
              from: { '@expr/literal': Table.fromDocuments(documents) },
              as: { y: 'x * 2' },
            },
          },
        },
      } as unknown as AbstractBlock);
    const root = () => {
      const node = engine.buildSnapshot().root!;
      return { props: node.props, error: node.error?.message ?? null };
    };

    render([{ x: 1 }]);
    await engine.waitUntilSettled();
    const first = root();

    render([{ x: 1 }, { x: 2 }]);
    await engine.waitUntilSettled();

    expect({ first, second: root() }).toEqual({
      first: { props: { rows: [{ x: 1, y: 2 }] }, error: null },
      second: {
        props: {
          rows: [
            { x: 1, y: 2 },
            { x: 2, y: 4 },
          ],
        },
        error: null,
      },
    });
    engine.dispose();
  });
});
