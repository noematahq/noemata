import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

describe('@block/cycle', () => {
  test('writes the current single item to the displayed binding and advances', async () => {
    const displayed$ = new BehaviorSubject<unknown>(null);
    const engine = await createTestEngine();
    engine.getRootContext().set('current', displayed$);

    const snapshot = await renderAndSettle(engine, {
      '@block/cycle': {
        data: { '@expr/literal': ['a', 'b', 'c'] },
        displayed: { '@expr/context_state': 'current' },
      },
    });

    // Delegates to @block/pagination with pageSize 1 → one page per item.
    expect(snapshot.root!.type).toBe('@element/pagination');
    expect(snapshot.root!.props).toMatchObject({ total: 3, page: 0, hasNext: true });

    // The single item (not a 1-element array) is written to the consumer binding.
    expect(displayed$.getValue()).toBe('a');

    // Advancing the page cycles to the next item.
    const setPage = snapshot.root!.props!.onPageChange as (next: number) => void;
    setPage(1);
    await engine.waitUntilSettled();
    expect(displayed$.getValue()).toBe('b');

    // The last item disables next instead of wrapping around.
    setPage(2);
    await engine.waitUntilSettled();
    expect(displayed$.getValue()).toBe('c');
    expect(engine.buildSnapshot().root!.props).toMatchObject({ page: 2, hasNext: false });

    engine.dispose();
  });
});
