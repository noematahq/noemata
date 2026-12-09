import { BehaviorSubject, Subject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { ElementOptionItem } from '@noemata/frames/shared/blocks/nodes/blocks/option/option_element.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderAndSettle,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';

describe('@block/option', () => {
  test('renders inside an inspect boundary that fills when the option fills', async () => {
    const engine = await createTestEngine();
    const render = async (width: 'fill' | '2xs') => {
      const snapshot = await renderAndSettle(engine, {
        '@block/option': { single: { options: [{ value: 'Alpha' }], width } },
      });
      return {
        type: snapshot.root!.type,
        fill: snapshot.root!.props!.fill ?? false,
        child: (snapshot.root!.props!.children as { type: string }).type,
      };
    };

    expect(await render('fill')).toEqual({
      type: '@element/inspectable',
      fill: true,
      child: '@element/option',
    });
    expect(await render('2xs')).toEqual({
      type: '@element/inspectable',
      fill: false,
      child: '@element/option',
    });
    engine.dispose();
  });

  test('renders single-select with eager options', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: [{ value: 'Alpha' }, { value: 'Beta', title: 'Second' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.type).toBe('@element/option');
    expect(snapshot.root!.props).toMatchObject({
      multiple: false,
      selected: '',
      input: '',
      open: false,
      search: 'none',
      clearable: false,
      display: 'full',
      // Options resolve eagerly by default (no open required) so the closed trigger
      // can display the selected item's title/icon.
      options: [{ value: 'Alpha' }, { value: 'Beta', title: 'Second' }],
    });
    expect(typeof snapshot.root!.props!.setSelected).toBe('function');
    expect(typeof snapshot.root!.props!.setInput).toBe('function');
    expect(typeof snapshot.root!.props!.setOpen).toBe('function');
    engine.dispose();
  });

  test('renders multi-select', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject([]));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        multiple: {
          options: [{ value: 'A' }, { value: 'B' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      multiple: true,
      selected: [],
    });
    engine.dispose();
  });

  test('reads selected from context binding', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject('Beta'));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: [{ value: 'Alpha' }, { value: 'Beta' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props!.selected).toBe('Beta');
    engine.dispose();
  });

  test('resolves placeholder expression', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          placeholder: { '@expr/literal': 'Choose one…' },
          options: [{ value: 'A' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props!.placeholder).toBe('Choose one…');
    engine.dispose();
  });

  test('resolves item value, title, and icon expressions', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: [
            { value: { '@expr/literal': 'resolved' } },
            { value: 'by_name', title: 'By name' },
            { value: 'by_icon', icon: { '@expr/literal': 'circle-alert' } },
          ],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props!.options).toEqual([
      { value: 'resolved' },
      { value: 'by_name', title: 'By name' },
      { value: 'by_icon', icon: 'circle-alert' },
    ]);
    engine.dispose();
  });

  test('lists every row of a table, reading only the item columns', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    engine.getRootContext().set(
      'opts',
      new BehaviorSubject(
        Table.fromArrays({
          value: ['/a', '/b', '/c'],
          title: ['A', 'B', 'C'],
          RequestCount: [3, 2, 1],
        }),
      ),
    );
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: { '@expr/get_context': 'opts' },
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ loading: false });
    expect(snapshot.root!.props!.options).toEqual([
      { value: '/a', title: 'A' },
      { value: '/b', title: 'B' },
      { value: '/c', title: 'C' },
    ] satisfies ElementOptionItem[]);
    engine.dispose();
  });

  test.each<{
    name: string;
    columns: Record<string, unknown[]>;
    expected: ElementOptionItem[];
  }>([
    {
      name: 'skips rows whose value is NULL or empty, and leaves out NULL and empty cells',
      columns: {
        value: ['/a', '', null, '/b'],
        title: [null, 'Blank', 'Null', ''],
        icon: ['circle-alert', null, null, null],
      },
      expected: [{ value: '/a', icon: 'circle-alert' }, { value: '/b' }],
    },
    {
      name: 'reads numeric cells as text',
      columns: { value: [200, 404] },
      expected: [{ value: '200' }, { value: '404' }],
    },
  ])('table rows: $name', async ({ columns, expected }) => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    engine.getRootContext().set('opts', new BehaviorSubject(Table.fromArrays(columns)));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: { '@expr/get_context': 'opts' },
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props!.options).toEqual(expected);
    engine.dispose();
  });

  test('lists every row of an @expr/query result read through @expr/get', async () => {
    const engine = await createTestEngine(
      undefined,
      undefined,
      undefined,
      createMockFrameRuntime(),
    );
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/context': {
        extend: {
          rows: { '@expr/data_table': { Route: ['/a', '/b', '/c'], Count: [1, 3, 2] } },
          route_options: {
            '@expr/query': {
              from: { '@expr/get': 'rows' },
              select: [{ as: { value: 'Route' } }, 'Count'],
              order_by: { by: { Count: 'desc' } },
            },
          },
        },
        block: {
          '@block/option': {
            single: {
              options: { '@expr/get': 'route_options' },
              selected: { '@expr/context_state': 'selected' },
            },
          },
        },
      },
    });

    expect(snapshot.root!.props!.options).toEqual([
      { value: '/b' },
      { value: '/c' },
      { value: '/a' },
    ] satisfies ElementOptionItem[]);
    engine.dispose();
  });

  test('an empty table resolves to no options and stops loading', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    engine.getRootContext().set('opts', new BehaviorSubject(Table.fromArrays({ value: [] })));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: { '@expr/get_context': 'opts' },
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({ loading: false, options: [] });
    engine.dispose();
  });

  test('lazy options resolve on open and are retained after close', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    engine.getRootContext().set('opts', new BehaviorSubject([{ value: 'Resolved A' }]));
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: { '@expr/get_context': 'opts' },
          lazy: true,
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    // Closed, never opened — nothing resolved yet.
    expect(snapshot.root!.props!.options).toEqual([]);
    // Lazy forces clearable.
    expect(snapshot.root!.props!.clearable).toBe(true);

    const setOpen = snapshot.root!.props!.setOpen as (next: boolean) => void;
    setOpen(true);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props!.options).toEqual([
      { value: 'Resolved A' },
    ] satisfies ElementOptionItem[]);

    // Close again — the resolved list is retained for the closed trigger.
    setOpen(false);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props).toMatchObject({
      open: false,
      loading: false,
      options: [{ value: 'Resolved A' }],
    });
    engine.dispose();
  });

  test('search mode: none by default, client for eager, external for lazy', async () => {
    const cases = [
      { props: { options: [{ value: 'A' }] }, search: 'none' },
      { props: { searchable: true, options: [{ value: 'A' }] }, search: 'client' },
      {
        props: { searchable: true, lazy: true, options: { '@expr/get_context': 'opts' } },
        search: 'external',
      },
      // An icon-only trigger has no text input.
      {
        props: { searchable: true, display: 'icon_only', options: [{ value: 'A' }] },
        search: 'none',
      },
    ] as const;

    for (const { props, search } of cases) {
      const engine = await createTestEngine();
      engine.getRootContext().set('selected', new BehaviorSubject(''));
      engine.getRootContext().set('opts', new BehaviorSubject([{ value: 'A' }]));
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/option': {
          single: {
            ...props,
            selected: { '@expr/context_state': 'selected' },
          },
        },
      });
      expect(snapshot.root!.props!.search).toBe(search);
      engine.dispose();
    }
  });

  test('searchable object form resolves the search placeholder', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          searchable: { placeholder: { '@expr/literal': 'Search services…' } },
          options: [{ value: 'A' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      search: 'client',
      searchPlaceholder: 'Search services…',
    });
    engine.dispose();
  });

  test('clearable object form resolves the empty label', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject([]));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        multiple: {
          clearable: { empty_label: { '@expr/literal': 'All services' } },
          options: [{ value: 'A' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      clearable: true,
      emptyLabel: 'All services',
    });
    engine.dispose();
  });

  test('surfaces loading while open and lazy options are unresolved', async () => {
    // `options` is driven by a context Subject that hasn't emitted, so once the
    // dropdown opens the reducer reports `loading` instead of suspending.
    const options$ = new Subject<Array<{ value: string }>>();
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    engine.getRootContext().set('opts', options$);
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: { '@expr/get_context': 'opts' },
          lazy: true,
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    // Closed — lazy, so not loading
    expect(snapshot.root!.props).toMatchObject({ loading: false, options: [] });

    const setOpen = snapshot.root!.props!.setOpen as (next: boolean) => void;
    setOpen(true);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    // Open, options still pending → loading, no error
    expect(snapshot.root!.props).toMatchObject({ loading: true, options: [] });
    expect(snapshot.root!.props!.error).toBeUndefined();

    // Resolve → loading clears, options populate
    options$.next([{ value: 'Alpha' }]);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);
    expect(snapshot.root!.props).toMatchObject({
      loading: false,
      options: [{ value: 'Alpha' }],
    });

    engine.dispose();
  });

  test('surfaces error when lazy option resolution fails', async () => {
    const options$ = new Subject<Array<{ value: string }>>();
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    engine.getRootContext().set('opts', options$);
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: { '@expr/get_context': 'opts' },
          lazy: true,
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    const setOpen = snapshot.root!.props!.setOpen as (next: boolean) => void;
    setOpen(true);
    await engine.waitUntilSettled();

    options$.error(new Error('Failed to load options'));
    await engine.waitUntilSettled();
    const errored = buildUnwrappedSnapshot(engine);

    expect(errored.root!.props!.loading).toBe(false);
    expect(errored.root!.props!.error).toBeInstanceOf(Error);
    expect((errored.root!.props!.error as Error).message).toBe('Failed to load options');

    engine.dispose();
  });

  test('reactivity: selected binding update re-renders', async () => {
    const subject$ = new BehaviorSubject('A');
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', subject$);
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: [{ value: 'A' }, { value: 'B' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props!.selected).toBe('A');

    subject$.next('B');
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props!.selected).toBe('B');
    engine.dispose();
  });

  test('setInput writes the block-owned search text', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(''));
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          searchable: true,
          options: [{ value: 'A' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props!.input).toBe('');

    const setInput = snapshot.root!.props!.setInput as (next: string) => void;
    setInput('hello');
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props!.input).toBe('hello');
    engine.dispose();
  });

  test('defaults selected to empty string for single when binding is undefined', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(undefined));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        single: {
          options: [{ value: 'A' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props!.selected).toBe('');
    engine.dispose();
  });

  test('defaults selected to empty array for multiple when binding is undefined', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject(undefined));
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/option': {
        multiple: {
          options: [{ value: 'A' }],
          selected: { '@expr/context_state': 'selected' },
        },
      },
    });

    expect(snapshot.root!.props!.selected).toEqual([]);
    engine.dispose();
  });
});
