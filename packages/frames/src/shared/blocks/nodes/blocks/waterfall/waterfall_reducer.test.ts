import { describe, expect, test } from 'vitest';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import {
  createTestEngine,
  renderUnwrappedAndSettle,
  unwrapBoundary,
} from '../../testing/create_test_engine.ts';
import type { WaterfallEvent } from './waterfall_element.ts';

describe('@block/waterfall', () => {
  const baseTime = new Date('2026-01-01T00:00:00Z').getTime();

  test('converts row data to waterfall events', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waterfall': {
        from: {
          '@expr/data_table': [
            { id: 'span-1', name: 'GET /api', t1: baseTime, t2: baseTime + 100, parent: null },
            {
              id: 'span-2',
              name: 'db.query',
              t1: baseTime + 10,
              t2: baseTime + 80,
              parent: 'span-1',
            },
          ],
        },
        x1: 't1',
        x2: 't2',
        y: 'id',
        label: 'name',
        parent_id: 'parent',
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/waterfall');

    const events = root.props!.events as WaterfallEvent[];

    expect(events).toHaveLength(2);

    expect(events[0]).toEqual({
      id: 'span-1',
      parentId: null,
      start: baseTime,
      end: baseTime + 100,
      duration: 100,
      header: { label: 'GET /api' },
    });

    expect(events[1]).toEqual({
      id: 'span-2',
      parentId: 'span-1',
      start: baseTime + 10,
      end: baseTime + 80,
      duration: 70,
      header: { label: 'db.query' },
    });

    // Nothing authored a colour, so the channel stays absent — its presence is
    // what turns the scale on.
    expect(root.props!.colorChannel).toBeUndefined();

    engine.dispose();
  });

  test('handles empty events', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waterfall': {
        from: { '@expr/data_table': [] },
        x1: 't1',
        x2: 't2',
        y: 'id',
        label: 'name',
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/waterfall');
    expect(root.props!.events).toEqual([]);

    engine.dispose();
  });

  test('coerces parent_id empty string to null', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waterfall': {
        from: {
          '@expr/data_table': [
            { id: 'root', name: 'root', t1: baseTime, t2: baseTime + 50, parent: '' },
          ],
        },
        x1: 't1',
        x2: 't2',
        y: 'id',
        label: 'name',
        parent_id: 'parent',
      },
    });

    const events = snapshot.root!.props!.events as Array<{ parentId: string | null }>;
    expect(events[0].parentId).toBeNull();

    engine.dispose();
  });

  test('parses ISO date strings for x1/x2', async () => {
    const engine = await createTestEngine();
    const iso1 = new Date(baseTime).toISOString();
    const iso2 = new Date(baseTime + 200).toISOString();

    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/waterfall': {
        from: {
          '@expr/data_table': [{ id: 'a', name: 'test', t1: iso1, t2: iso2, parent: null }],
        },
        x1: 't1',
        x2: 't2',
        y: 'id',
        label: 'name',
        parent_id: 'parent',
      },
    });

    const events = snapshot.root!.props!.events as Array<{
      start: number;
      end: number;
      duration: number;
    }>;

    expect(events[0].start).toBe(baseTime);
    expect(events[0].end).toBe(baseTime + 200);
    expect(events[0].duration).toBe(200);

    engine.dispose();
  });

  describe('subtitle', () => {
    test('a column reading becomes the span’s second line', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/waterfall': {
          from: {
            '@expr/data_table': [
              { id: 'a', name: 'GET /api', service: 'frontend', t1: baseTime, t2: baseTime + 10 },
              // An empty reading leaves the line blank rather than printing it.
              { id: 'b', name: 'db.query', service: '', t1: baseTime, t2: baseTime + 5 },
            ],
          },
          x1: 't1',
          x2: 't2',
          y: 'id',
          label: 'name',
          subtitle: 'service',
        },
      });

      const events = snapshot.root!.props!.events as WaterfallEvent[];
      // Both carry the key: its presence is what makes the row two lines, and
      // that must follow the authoring rather than what the data happens to say.
      expect(events.map((event) => event.header)).toEqual([
        { label: 'GET /api', subtitle: 'frontend' },
        { label: 'db.query', subtitle: '' },
      ]);

      engine.dispose();
    });

    test('the panel shows `description` as its tooltip alongside a subtitle', async () => {
      const engine = await createTestEngine();
      await renderUnwrappedAndSettle(engine, {
        '@block/waterfall': {
          from: {
            '@expr/data_table': [
              { id: 'a', name: 'GET /api', service: 'frontend', t1: baseTime, t2: baseTime + 10 },
            ],
          },
          x1: 't1',
          x2: 't2',
          y: 'id',
          label: 'name',
          subtitle: 'service',
          title: 'Trace',
          description: 'Spans of this request.',
        },
      });

      const panel = engine.buildSnapshot().root!.props!.children as SnapshotNode;
      expect(panel.type).toBe('@element/panel');
      expect(Object.keys(panel.props!.children as object).sort()).toEqual([
        'body',
        'description',
        'title',
      ]);

      engine.dispose();
    });
  });

  describe('color', () => {
    const colored = (rows: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
      '@block/waterfall': {
        from: { '@expr/data_table': rows },
        x1: 't1',
        x2: 't2',
        y: 'id',
        label: 'name',
        color: 'c',
        ...extra,
      },
    });

    test('the reading rides on the span and the channel names its column', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        colored([
          { id: 'a', name: 'a', c: 'frontend', t1: baseTime, t2: baseTime + 10 },
          { id: 'b', name: 'b', c: 'checkout', t1: baseTime, t2: baseTime + 10 },
        ]),
      );

      const events = snapshot.root!.props!.events as WaterfallEvent[];
      expect(events.map((event) => event.header)).toEqual([
        { label: 'a', color: { value: 'frontend' } },
        { label: 'b', color: { value: 'checkout' } },
      ]);
      expect(snapshot.root!.props!.colorChannel).toEqual({ kind: 'categorical' });

      engine.dispose();
    });

    test('an all-numeric column ramps instead of assigning per value', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        colored([
          { id: 'a', name: 'a', c: 12, t1: baseTime, t2: baseTime + 10 },
          { id: 'b', name: 'b', c: 40, t1: baseTime, t2: baseTime + 10 },
        ]),
      );

      expect(snapshot.root!.props!.colorChannel).toEqual({ kind: 'numeric' });

      engine.dispose();
    });

    test('`scales.color` reaches the renderer resolved', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        colored([{ id: 'a', name: 'a', c: 'Error', t1: baseTime, t2: baseTime + 10 }], {
          scales: { color: { range: { palette: 'outcome' } } },
        }),
      );

      const channel = snapshot.root!.props!.colorChannel as { scale: { range: string[] } };
      // The palette resolved to the theme's own variables, matched by entry name.
      expect(channel.scale.range).toEqual([
        'var(--chakra-colors-chart-outcome-unset)',
        'var(--chakra-colors-chart-outcome-ok)',
        'var(--chakra-colors-chart-outcome-error)',
      ]);

      engine.dispose();
    });
  });

  describe('click', () => {
    const spans = [
      {
        id: 'span-1',
        name: 'GET /api',
        service: 'frontend',
        t1: baseTime,
        t2: baseTime + 100,
        parent: null,
      },
      {
        id: 'span-2',
        name: 'db.query',
        service: 'postgres',
        t1: baseTime + 10,
        t2: baseTime + 80,
        parent: 'span-1',
      },
    ];

    /** Base props; `click`/`as` are layered on per test. */
    const waterfall = (extra: Record<string, unknown>) => ({
      '@block/waterfall': {
        from: { '@expr/data_table': spans },
        x1: 't1',
        x2: 't2',
        y: 'id',
        label: 'name',
        parent_id: 'parent',
        ...extra,
      },
    });

    const detailOf = (root: SnapshotNode): SnapshotNode | null => {
      const children = (root.props!.children ?? {}) as { detail?: SnapshotNode | null };
      return children.detail ?? null;
    };

    test('without `click` the waterfall stays inert', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, waterfall({}));

      const root = snapshot.root!;
      expect(root.props!.onHeaderClick).toBeUndefined();
      expect(root.props!.onBarClick).toBeUndefined();
      expect(root.props!.rowAriaHasPopup).toBeUndefined();
      expect(detailOf(root)).toBeNull();

      engine.dispose();
    });

    test('`click` advertises the popup on both the label and the bar', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        waterfall({
          click: { '@block/drawer': { title: 'Span', '@block/text': 'detail' } },
        }),
      );

      const root = snapshot.root!;
      expect(root.props!.rowAriaHasPopup).toBe('dialog');
      expect(typeof root.props!.onHeaderClick).toBe('function');
      // The label and the bar activate the same span, so they share a handler.
      expect(root.props!.onBarClick).toBe(root.props!.onHeaderClick);
      // Nothing is selected until a span is clicked.
      expect(detailOf(root)).toBeNull();
      expect(root.props!.expandedId).toBeUndefined();

      engine.dispose();
    });

    test('a span click renders the span-scoped detail surface', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        waterfall({
          click: {
            '@block/drawer': {
              title: 'Span',
              '@block/text': { text: { '@expr/get_context': 'service' } },
            },
          },
        }),
      );

      const onHeaderClick = snapshot.root!.props!.onHeaderClick as (e: WaterfallEvent) => void;
      const events = snapshot.root!.props!.events as WaterfallEvent[];

      onHeaderClick(events[1]);
      await engine.waitUntilSettled();

      const root = unwrapBoundary(engine.buildSnapshot().root!);
      expect(root.props!.expandedId).toBe('span-2');
      const detail = detailOf(root);
      expect(detail).not.toBeNull();
      expect(detail!.type).toBe('@element/drawer');
      const detailProps = detail!.props as {
        open: boolean;
        children: { body: { props: { text: string } } };
      };
      expect(detailProps.open).toBe(true);
      expect(detailProps.children.body.props.text).toBe('postgres');

      engine.dispose();
    });

    test('a synthetic row with no source span is inert', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        waterfall({
          click: { '@block/drawer': { title: 'Span', '@block/text': 'detail' } },
        }),
      );

      const onHeaderClick = snapshot.root!.props!.onHeaderClick as (e: WaterfallEvent) => void;
      // Repetition-group summaries and the orphan parent are component-made
      // rows whose id never came from the table.
      onHeaderClick({
        id: '__orphans__',
        parentId: null,
        start: baseTime,
        end: baseTime + 1,
        duration: 1,
        header: 'Orphans',
      });
      await engine.waitUntilSettled();

      expect(detailOf(unwrapBoundary(engine.buildSnapshot().root!))).toBeNull();

      engine.dispose();
    });

    test('`as` publishes the clicked span as a single-row table', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        waterfall({
          as: 'selected',
          click: {
            '@block/drawer': {
              title: 'Span',
              '@block/kv': {
                from: 'selected',
                chrome: false,
                columns: [
                  { value: 'service', title: 'Service' },
                  { value: 'name', title: 'Span' },
                ],
              },
            },
          },
        }),
      );

      const onBarClick = snapshot.root!.props!.onBarClick as (e: WaterfallEvent) => void;
      const events = snapshot.root!.props!.events as WaterfallEvent[];
      onBarClick(events[1]);
      await engine.waitUntilSettled();

      const detail = detailOf(unwrapBoundary(engine.buildSnapshot().root!));
      const body = unwrapBoundary(
        (detail!.props as { children: { body: SnapshotNode } }).children.body,
      );
      expect(body.type).toBe('@element/kv');
      const values = Object.values(
        (body.props as { children: { values: Record<string, SnapshotNode> } }).children.values,
      ).map((value) => (value.props as { text?: string }).text);
      expect(values).toEqual(['postgres', 'db.query']);

      engine.dispose();
    });

    test('closing the drawer clears the selection', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(
        engine,
        waterfall({
          click: { '@block/drawer': { title: 'Span', '@block/text': 'detail' } },
        }),
      );

      const onHeaderClick = snapshot.root!.props!.onHeaderClick as (e: WaterfallEvent) => void;
      const events = snapshot.root!.props!.events as WaterfallEvent[];
      onHeaderClick(events[0]);
      await engine.waitUntilSettled();

      const detail = detailOf(unwrapBoundary(engine.buildSnapshot().root!));
      const setOpen = (detail!.props as { setOpen: (open: boolean) => void }).setOpen;
      setOpen(false);
      await engine.waitUntilSettled();

      const root = unwrapBoundary(engine.buildSnapshot().root!);
      expect(detailOf(root)).toBeNull();
      expect(root.props!.expandedId).toBeUndefined();

      engine.dispose();
    });
  });
});
