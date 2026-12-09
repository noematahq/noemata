import { NEVER, throwError } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';

function mockRuntimeWithValues(values: string[]) {
  return createMockFrameRuntime({
    metadata: { values: vi.fn().mockResolvedValue(values.map((value) => ({ value }))) },
  });
}

describe('@block/facet', () => {
  test('renders as @element/facet with the field values in list mode', async () => {
    const db = mockRuntimeWithValues(['opus', 'sonnet']);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderAndSettle(engine, {
      '@block/facet': { field: 'Model' },
    });

    expect(snapshot.root!.type).toBe('@element/facet');
    expect(snapshot.root!.props).toMatchObject({
      selected: [],
      title: 'Model',
      loading: false,
      options: [{ title: 'opus' }, { title: 'sonnet' }],
    });
    expect(typeof snapshot.root!.props!.setSelected).toBe('function');
    engine.dispose();
  });

  test('queries autocomplete values with an empty prefix', async () => {
    const valuesSpy = vi.fn().mockResolvedValue([{ value: 'opus' }]);
    const db = createMockFrameRuntime({ metadata: { values: valuesSpy } });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    await renderAndSettle(engine, { '@block/facet': { field: 'Model' } });

    expect(valuesSpy).toHaveBeenCalled();
    expect(valuesSpy.mock.calls[0][0]).toMatchObject({ field: 'Model', value: '' });
    engine.dispose();
  });

  test('uses a custom title and defaults the limit to 5', async () => {
    const db = mockRuntimeWithValues(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderAndSettle(engine, {
      '@block/facet': { field: 'Model', title: 'Models' },
    });

    expect(snapshot.root!.props!.title).toBe('Models');
    expect(snapshot.root!.props!.options).toHaveLength(5);
    engine.dispose();
  });

  test('omits the title when title is false', async () => {
    const db = mockRuntimeWithValues(['opus']);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderAndSettle(engine, {
      '@block/facet': { field: 'Model', title: false },
    });

    expect(snapshot.root!.props!.title).toBeUndefined();
    engine.dispose();
  });

  test('honours an explicit limit', async () => {
    const db = mockRuntimeWithValues(['a', 'b', 'c', 'd']);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderAndSettle(engine, {
      '@block/facet': { field: 'Model', limit: 2 },
    });

    expect(snapshot.root!.props!.options).toEqual([{ title: 'a' }, { title: 'b' }]);
    engine.dispose();
  });

  test('keeps a selected value visible even when it falls outside the cap', async () => {
    const db = mockRuntimeWithValues(['a', 'b', 'c', 'd']);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    let snapshot = await renderAndSettle(engine, {
      '@block/facet': { field: 'Model', limit: 2 },
    });

    const setSelected = snapshot.root!.props!.setSelected as (next: string[]) => void;
    setSelected(['d']);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();

    expect(snapshot.root!.props!.options).toEqual([{ title: 'a' }, { title: 'b' }, { title: 'd' }]);
    engine.dispose();
  });

  test('surfaces an error when value resolution fails', async () => {
    const db = createMockFrameRuntime({
      metadata: { values: vi.fn().mockRejectedValue(new Error('Failed to load values')) },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderAndSettle(engine, { '@block/facet': { field: 'Model' } });

    expect(snapshot.root!.props!.loading).toBe(false);
    expect(snapshot.root!.props!.error).toBeInstanceOf(Error);
    expect((snapshot.root!.props!.error as Error).message).toBe('Failed to load values');
    engine.dispose();
  });

  test('omits the search input when not searchable', async () => {
    const db = mockRuntimeWithValues(['opus']);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderAndSettle(engine, { '@block/facet': { field: 'Model' } });

    expect(snapshot.root!.type).toBe('@element/facet');
    expect(snapshot.root!.props!.setInput).toBeUndefined();
    expect(snapshot.root!.props!.input).toBeUndefined();
    engine.dispose();
  });

  test('renders a search input on the list when searchable', async () => {
    const db = mockRuntimeWithValues(['opus']);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderAndSettle(engine, {
      '@block/facet': { field: 'Model', searchable: true },
    });

    expect(snapshot.root!.type).toBe('@element/facet');
    expect(snapshot.root!.props!.input).toBe('');
    expect(typeof snapshot.root!.props!.setInput).toBe('function');
    expect(snapshot.root!.props!.placeholder).toBe('Search Model…');
    engine.dispose();
  });

  test('uses an explicit placeholder when searchable', async () => {
    const db = mockRuntimeWithValues([]);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderAndSettle(engine, {
      '@block/facet': {
        field: 'Model',
        searchable: { placeholder: 'Find a model…' },
      },
    });

    expect(snapshot.root!.props!.placeholder).toBe('Find a model…');
    engine.dispose();
  });

  test('re-queries values with the typed prefix when searchable', async () => {
    const valuesSpy = vi.fn(async (opts: { value?: string }) =>
      ['opus', 'sonnet']
        .filter((value) => value.startsWith(opts.value ?? ''))
        .map((value) => ({ value })),
    );
    const db = createMockFrameRuntime({ metadata: { values: valuesSpy } });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    let snapshot = await renderAndSettle(engine, {
      '@block/facet': { field: 'Model', searchable: true },
    });

    const setInput = snapshot.root!.props!.setInput as (next: string) => void;
    setInput('son');
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();

    expect(snapshot.root!.props!.input).toBe('son');
    expect(snapshot.root!.props!.options).toEqual([{ title: 'sonnet' }]);
    expect(valuesSpy.mock.calls.at(-1)![0]).toMatchObject({ field: 'Model', value: 'son' });
    engine.dispose();
  });

  test('keeps a selected value visible when it does not match the search', async () => {
    const valuesSpy = vi.fn(async (opts: { value?: string }) =>
      ['opus', 'sonnet']
        .filter((value) => value.startsWith(opts.value ?? ''))
        .map((value) => ({ value })),
    );
    const db = createMockFrameRuntime({ metadata: { values: valuesSpy } });
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    let snapshot = await renderAndSettle(engine, {
      '@block/facet': { field: 'Model', searchable: true },
    });

    const setSelected = snapshot.root!.props!.setSelected as (next: string[]) => void;
    setSelected(['opus']);
    const setInput = snapshot.root!.props!.setInput as (next: string) => void;
    setInput('son');
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();

    // 'opus' no longer matches the prefix but stays visible because it's selected.
    expect(snapshot.root!.props!.options).toEqual([{ title: 'sonnet' }, { title: 'opus' }]);
    engine.dispose();
  });

  test('selection updates through the in-memory binding', async () => {
    const db = mockRuntimeWithValues(['opus', 'sonnet']);
    const engine = await createTestEngine(undefined, undefined, undefined, db);
    let snapshot = await renderAndSettle(engine, { '@block/facet': { field: 'Model' } });

    expect(snapshot.root!.props!.selected).toEqual([]);

    const setSelected = snapshot.root!.props!.setSelected as (next: string[]) => void;
    setSelected(['opus']);
    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();

    expect(snapshot.root!.props!.selected).toEqual(['opus']);
    engine.dispose();
  });
});

test.each(['pending', 'failed'])('retains options across title changes while %s', async (state) => {
  const engine = await createTestEngine(undefined, {
    '@expr/autocomplete': class extends ExpressionInstance {
      readonly output$ = state === 'pending' ? NEVER : throwError(() => new Error('Unavailable'));

      next(): void {}

      dispose(): void {}
    },
  });
  try {
    const render = (title: string) =>
      renderAndSettle(engine, {
        '@block/facet': { field: 'Model', title },
      });
    const first = await render('Before');
    const second = await render('After');
    expect(second.root!.props).toMatchObject({
      title: 'After',
      options: [],
      loading: state === 'pending',
    });
    expect(second.root!.props!.options).toBe(first.root!.props!.options);
  } finally {
    engine.dispose();
  }
});
