import { BehaviorSubject } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import {
  buildUnwrappedSnapshot,
  createTestEngine,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';

describe('@block/field_filter', () => {
  test('renders as @element/option in multi-select mode', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': {
        field: 'StatusCode',
        placeholder: 'Filter by status…',
      },
    });

    expect(snapshot.root!.type).toBe('@element/option');
    expect(snapshot.root!.props).toMatchObject({
      multiple: true,
      selected: [],
      input: '',
      open: false,
      options: [],
      placeholder: 'Filter by status…',
      // A filter control is searched (the input drives the autocomplete
      // expression) and clearable in one gesture.
      search: 'external',
      clearable: true,
    });
    expect(typeof snapshot.root!.props!.setSelected).toBe('function');
    expect(typeof snapshot.root!.props!.setInput).toBe('function');
    expect(typeof snapshot.root!.props!.setOpen).toBe('function');
    engine.dispose();
  });

  test('resolves placeholder expression', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': {
        field: 'HttpMethod',
        placeholder: { '@expr/literal': 'Filter by method…' },
      },
    });

    expect(snapshot.root!.props!.placeholder).toBe('Filter by method…');
    engine.dispose();
  });

  test('calls autocomplete.values with field and typed input', async () => {
    const valuesSpy = vi.fn().mockResolvedValue([{ value: 'GET' }, { value: 'POST' }]);
    const db = createMockFrameRuntime({ metadata: { values: valuesSpy } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': {
        field: 'HttpMethod',
        placeholder: 'Filter…',
      },
    });

    // Open the combobox so options are resolved
    const setOpen = snapshot.root!.props!.setOpen as (next: boolean) => void;
    setOpen(true);
    await engine.waitUntilSettled();

    // Type a search prefix
    const setInput = snapshot.root!.props!.setInput as (next: string) => void;
    setInput('G');
    await engine.waitUntilSettled();
    await new Promise<void>((r) => setTimeout(r, 50));
    await engine.waitUntilSettled();

    expect(valuesSpy).toHaveBeenCalled();
    expect(valuesSpy.mock.calls[0][0]).toMatchObject({ field: 'HttpMethod' });
    // The typed text reaches the autocomplete through the option block's
    // `_search` scope binding.
    const lastCall = valuesSpy.mock.calls[valuesSpy.mock.calls.length - 1][0];
    expect(lastCall).toMatchObject({ field: 'HttpMethod', value: 'G' });
    engine.dispose();
  });

  test('options are resolved lazily (only when open)', async () => {
    const valuesSpy = vi.fn().mockResolvedValue([{ value: 'GET' }]);
    const db = createMockFrameRuntime({ metadata: { values: valuesSpy } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': {
        field: 'HttpMethod',
        placeholder: 'Filter…',
      },
    });

    // Closed — options list is empty (lazy evaluation)
    expect(snapshot.root!.props!.options).toEqual([]);
    engine.dispose();
  });

  test('options populate when combobox is opened', async () => {
    const valuesSpy = vi.fn().mockResolvedValue([{ value: 'GET' }, { value: 'POST' }]);
    const db = createMockFrameRuntime({ metadata: { values: valuesSpy } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': {
        field: 'HttpMethod',
        placeholder: 'Filter…',
      },
    });

    const setOpen = snapshot.root!.props!.setOpen as (next: boolean) => void;
    setOpen(true);
    await engine.waitUntilSettled();
    await new Promise<void>((r) => setTimeout(r, 50));
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props!.options).toEqual([
      { value: 'GET', title: 'GET' },
      { value: 'POST', title: 'POST' },
    ]);
    engine.dispose();
  });

  test('selected values update reactively via internal binding', async () => {
    const engine = await createTestEngine();
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': {
        field: 'StatusCode',
        placeholder: 'Filter…',
      },
    });

    expect(snapshot.root!.props!.selected).toEqual([]);

    const setSelected = snapshot.root!.props!.setSelected as (next: string[]) => void;
    setSelected(['200', '404']);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props!.selected).toEqual(['200', '404']);
    engine.dispose();
  });

  test('field prop change triggers autocomplete re-query', async () => {
    const valuesSpy = vi.fn().mockResolvedValue([]);
    const db = createMockFrameRuntime({ metadata: { values: valuesSpy } });

    const engine = await createTestEngine(undefined, undefined, undefined, db);

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': { field: 'StatusCode', placeholder: 'Filter…' },
    });

    const setOpen = snapshot.root!.props!.setOpen as (next: boolean) => void;
    setOpen(true);
    await engine.waitUntilSettled();
    await new Promise<void>((r) => setTimeout(r, 50));
    await engine.waitUntilSettled();

    const callsBefore = valuesSpy.mock.calls.length;

    // Re-render with a different field
    engine.render({ '@block/field_filter': { field: 'HttpMethod', placeholder: 'Filter…' } });
    await engine.waitUntilSettled();
    await new Promise<void>((r) => setTimeout(r, 50));
    await engine.waitUntilSettled();

    expect(valuesSpy.mock.calls.length).toBeGreaterThan(callsBefore);
    const lastCall = valuesSpy.mock.calls[valuesSpy.mock.calls.length - 1][0];
    expect(lastCall).toMatchObject({ field: 'HttpMethod' });
    engine.dispose();
  });

  test('selected state is not exposed on the context — state is internal', async () => {
    // Selection is managed entirely inside @block/field_filter via a BehaviorSubject
    // created in useMemo([]). The root context should not have a 'selected' key
    // injected from outside.
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': {
        field: 'StatusCode',
        placeholder: 'Filter…',
      },
    });

    // The element should start with an empty array for selected (internal state)
    expect(snapshot.root!.props!.selected).toEqual([]);
    expect(snapshot.root!.props!.multiple).toBe(true);
    engine.dispose();
  });

  test('input state is not externally required — defaults to empty string', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': {
        field: 'Service',
        placeholder: 'Filter…',
      },
    });

    expect(snapshot.root!.props!.input).toBe('');
    engine.dispose();
  });

  test('selected state persists across field prop changes', async () => {
    const engine = await createTestEngine();

    // First render — select some values
    let snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/field_filter': { field: 'StatusCode', placeholder: 'Filter 1' },
    });

    const setSelected = snapshot.root!.props!.setSelected as (next: string[]) => void;
    setSelected(['200']);
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props!.selected).toEqual(['200']);

    // Re-render with a different field — selected state persists because
    // the internal BehaviorSubject has stable identity (useMemo with [] deps)
    engine.render({ '@block/field_filter': { field: 'HttpMethod', placeholder: 'Filter 2' } });
    await engine.waitUntilSettled();
    snapshot = buildUnwrappedSnapshot(engine);

    expect(snapshot.root!.props!.selected).toEqual(['200']);
    engine.dispose();
  });
});

test('rebinds the option when the selection source changes', async () => {
  const engine = await createTestEngine();
  const first = new BehaviorSubject<string[]>([]);
  const second = new BehaviorSubject<string[]>([]);
  try {
    const render = (selected: BehaviorSubject<string[]>) =>
      renderUnwrappedAndSettle(engine, {
        '@block/field_filter': { field: 'StatusCode', selected: { '@expr/raw': selected } },
      });
    await render(first);
    const snapshot = await render(second);
    const setSelected = snapshot.root!.props!.setSelected as (value: string[]) => void;
    setSelected(['200']);
    expect({ first: first.value, second: second.value }).toEqual({ first: [], second: ['200'] });
  } finally {
    engine.dispose();
  }
});
