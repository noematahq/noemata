import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { bindMockStatement, createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';

describe('@block/pagination', () => {
  test('renders with literal data and default page size', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', new BehaviorSubject<unknown[]>([]));
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
        displayed: { '@expr/context_state': 'displayed' },
      },
    });

    expect(snapshot.root!.type).toBe('@element/pagination');
    expect(snapshot.root!.props).toMatchObject({
      loading: false,
      compact: false,
      page: 0,
      pageSize: 10,
      rowCount: 10,
      hasNext: true,
      total: 12,
    });
    expect(typeof snapshot.root!.props!.onPageChange).toBe('function');
    engine.dispose();
  });

  test('custom page size sizes the pages', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', new BehaviorSubject<unknown[]>([]));
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 3,
      },
    });

    expect(snapshot.root!.props).toMatchObject({ pageSize: 3, rowCount: 3, total: 10 });
    engine.dispose();
  });

  test('writes paginated slice to the displayed binding', async () => {
    const displayed$ = new BehaviorSubject<unknown[]>([]);
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', displayed$);
    await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': ['a', 'b', 'c', 'd', 'e'] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 2,
      },
    });

    // First page: items 0-1
    expect(displayed$.getValue()).toEqual(['a', 'b']);
    engine.dispose();
  });

  test('page change updates displayed slice', async () => {
    const displayed$ = new BehaviorSubject<unknown[]>([]);
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', displayed$);
    let snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': ['a', 'b', 'c', 'd', 'e'] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 2,
      },
    });

    expect(displayed$.getValue()).toEqual(['a', 'b']);

    // Navigate to page 1
    const setPage = snapshot.root!.props!.onPageChange as (next: number) => void;
    setPage(1);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();

    expect(snapshot.root!.props!.page).toBe(1);
    expect(displayed$.getValue()).toEqual(['c', 'd']);
    engine.dispose();
  });

  test('last page contains remaining items', async () => {
    const displayed$ = new BehaviorSubject<unknown[]>([]);
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', displayed$);
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': ['a', 'b', 'c', 'd', 'e'] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 2,
      },
    });

    // Navigate to last page (page 2: index 4)
    const setPage = snapshot.root!.props!.onPageChange as (next: number) => void;
    setPage(2);
    await engine.waitUntilSettled();

    expect(displayed$.getValue()).toEqual(['e']);
    engine.dispose();
  });

  test('compact prop is forwarded', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', new BehaviorSubject<unknown[]>([]));
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': [1, 2, 3] },
        displayed: { '@expr/context_state': 'displayed' },
        compact: true,
      },
    });

    expect(snapshot.root!.props!.compact).toBe(true);
    engine.dispose();
  });

  test('page binding controls initial page', async () => {
    const displayed$ = new BehaviorSubject<unknown[]>([]);
    const page_index$ = new BehaviorSubject<number>(1);
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', displayed$);
    engine.getRootContext().set('page', page_index$);
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': ['a', 'b', 'c', 'd', 'e'] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 2,
        page: { '@expr/context_state': 'page' },
      },
    });

    expect(snapshot.root!.props!.page).toBe(1);
    expect(displayed$.getValue()).toEqual(['c', 'd']);
    engine.dispose();
  });

  test('page binding reacts to external updates', async () => {
    const displayed$ = new BehaviorSubject<unknown[]>([]);
    const page_index$ = new BehaviorSubject<number>(0);
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', displayed$);
    engine.getRootContext().set('page', page_index$);
    let snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': ['a', 'b', 'c', 'd', 'e'] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 2,
        page: { '@expr/context_state': 'page' },
      },
    });

    expect(snapshot.root!.props!.page).toBe(0);
    expect(displayed$.getValue()).toEqual(['a', 'b']);

    // External update to page binding
    page_index$.next(2);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();

    expect(snapshot.root!.props!.page).toBe(2);
    expect(displayed$.getValue()).toEqual(['e']);
    engine.dispose();
  });

  test('empty data shows the first page with no rows and no next page', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', new BehaviorSubject<unknown[]>([]));
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': [] },
        displayed: { '@expr/context_state': 'displayed' },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      page: 0,
      rowCount: 0,
      hasNext: false,
      total: 0,
    });
    engine.dispose();
  });

  test('expressible page size via expression', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', new BehaviorSubject<unknown[]>([]));
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': [1, 2, 3, 4, 5, 6] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: { '@expr/literal': 2 },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ pageSize: 2, rowCount: 2, total: 6 });
    engine.dispose();
  });

  test('a literal page is read-only (navigation disabled)', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', new BehaviorSubject<unknown[]>([]));
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': [1, 2, 3, 4, 5, 6] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 2,
        page: 1,
      },
    });

    expect(snapshot.root!.props!.page).toBe(1);
    expect(snapshot.root!.props!.onPageChange).toBeUndefined();
    engine.dispose();
  });

  test('a page past the end of the items shows the last page', async () => {
    const displayed$ = new BehaviorSubject<unknown[]>([]);
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', displayed$);
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': ['a', 'b', 'c', 'd', 'e'] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 2,
        page: 9,
      },
    });

    expect(snapshot.root!.props).toMatchObject({ page: 2, rowCount: 1, hasNext: false, total: 5 });
    expect(displayed$.getValue()).toEqual(['e']);
    engine.dispose();
  });

  test('a clamped page is written back into a writable page binding', async () => {
    const page$ = new BehaviorSubject<number>(9);
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', new BehaviorSubject<unknown[]>([]));
    engine.getRootContext().set('page', page$);
    await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': ['a', 'b', 'c', 'd', 'e'] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 2,
        page: { '@expr/context_state': 'page' },
      },
    });

    expect(page$.getValue()).toBe(2);
    engine.dispose();
  });

  test('a page size below 1 pages one item at a time', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('displayed', new BehaviorSubject<unknown[]>([]));
    const snapshot = await renderAndSettle(engine, {
      '@block/pagination': {
        data: { '@expr/literal': ['a', 'b', 'c'] },
        displayed: { '@expr/context_state': 'displayed' },
        page_size: 0,
      },
    });

    expect(snapshot.root!.props).toMatchObject({ page: 0, pageSize: 1, hasNext: true, total: 3 });
    engine.dispose();
  });

  test('a tagged query pages in the database with prev/next and no total', async () => {
    const sqls: string[] = [];
    const db = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          const sql = bindMockStatement(query).readable.replace(/\s+/g, ' ');
          sqls.push(sql);
          const [, offset, size] = /LIMIT (\d+), (\d+)$/.exec(sql)!.map(Number);
          return Table.fromArrays({
            n: Array.from({ length: 7 }, (_, i) => i).slice(offset, offset! + size!),
          });
        },
      },
    });
    const displayed$ = new BehaviorSubject<unknown[]>([]);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    engine.getRootContext().set('displayed', displayed$);
    const tree = {
      '@block/context': {
        extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
        '@block/pagination': {
          data: { query: 'SELECT n FROM numbers' },
          displayed: { '@expr/context_state': 'displayed' },
          page_size: 3,
        },
      },
    };
    let snapshot = await renderAndSettle(engine, tree);

    const readDisplayed = () => displayed$.getValue().map((row) => (row as { n: number }).n);
    expect(snapshot.root!.props).toMatchObject({
      page: 0,
      rowCount: 3,
      hasNext: true,
      total: null,
    });
    expect(readDisplayed()).toEqual([0, 1, 2]);

    const setPage = snapshot.root!.props!.onPageChange as (next: number) => void;
    setPage(2);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();

    expect(snapshot.root!.props).toMatchObject({ page: 2, rowCount: 1, hasNext: false });
    expect(readDisplayed()).toEqual([6]);
    expect(sqls.map((sql) => /LIMIT \d+, \d+$/.exec(sql)![0])).toEqual([
      'LIMIT 0, 4',
      'LIMIT 6, 4',
    ]);
    for (const sql of sqls) {
      expect(sql).not.toMatch(/count\(\)/);
    }
    engine.dispose();
  });
});
