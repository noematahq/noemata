import { describe, expect, test } from 'vitest';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import {
  createTestEngine,
  renderAndSettle,
  renderUnwrappedAndSettle,
} from '../../testing/create_test_engine.ts';
import type {
  ElementTimelineInput,
  TimelineChip,
  TimelineItem,
  TimelineLabel,
} from './timeline_element.ts';

describe('@block/timeline', () => {
  const baseTime = new Date('2026-08-21T14:00:00Z').getTime();
  const minute = 60_000;

  test('converts rows to timeline items, sorted by time', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/timeline': {
        rail: {
          from: {
            '@expr/data_table': [
              {
                ts: baseTime + 30 * minute,
                name: 'Error burst',
                level: 'critical',
                note: '41 occurrences',
              },
              {
                ts: baseTime,
                name: 'Deploy v2.14.2',
                level: 'neutral',
                note: null,
              },
            ],
          },
          x1: 'ts',
          label: 'name',
          severity: 'level',
          detail: 'note',
        },
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/timeline');

    const props = root.props as unknown as ElementTimelineInput;
    expect(props.items).toEqual([
      { index: 1, t: baseTime, label: 'Deploy v2.14.2', severity: 'neutral' },
      {
        index: 0,
        t: baseTime + 30 * minute,
        label: 'Error burst',
        severity: 'critical',
        detail: '41 occurrences',
      },
    ] satisfies TimelineItem[]);

    // No ambient timerange in the test engine, so the domain pads the extent.
    const pad = Math.max(30 * minute * 0.02, minute);
    expect(props.domain).toEqual({ start: baseTime - pad, end: baseTime + 30 * minute + pad });

    // Default layout is `rail`.
    expect(props.layout).toBe('rail');
    // No defer entries in flight.
    expect(props.pendingDefers).toBeUndefined();

    engine.dispose();
  });

  test('{ tall } surfaces layout: tall and a resolved tall config', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/timeline': {
        tall: {
          from: {
            '@expr/data_table': [{ ts: baseTime, name: 'Alert fired', level: 'critical' }],
          },
          x1: 'ts',
          label: 'name',
          severity: 'level',
        },
      },
    });
    const props = snapshot.root!.props as unknown as ElementTimelineInput;
    expect(props.layout).toBe('tall');
    expect(props.tall).toEqual({ compact: false, rowHeight: '1.5', cap: 8 });
    engine.dispose();
  });

  test('tall compact + cap resolve into the element config', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/timeline': {
        tall: {
          from: {
            '@expr/data_table': [{ ts: baseTime, name: 'Alert fired', level: 'critical' }],
          },
          x1: 'ts',
          label: 'name',
          severity: 'level',
          compact: true,
          overflow: { cap: { rows: 3 } },
        },
      },
    });
    const props = snapshot.root!.props as unknown as ElementTimelineInput;
    expect(props.tall).toEqual({ compact: true, rowHeight: '1', cap: 3 });
    engine.dispose();
  });

  test('reads windows from the events and extends the domain to closed ends', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/timeline': {
        rail: {
          from: {
            '@expr/data_table': [
              { ts: baseTime, name: 'Alert fired', resolved: baseTime + 90 * minute, open: true },
              { ts: baseTime + 60 * minute, name: 'Deploy', resolved: null, open: false },
            ],
          },
          x1: 'ts',
          x2: 'resolved',
          window: 'open',
          label: 'name',
        },
      },
    });

    const props = snapshot.root!.props as unknown as ElementTimelineInput;
    expect(props.items.map(({ label, window }) => ({ label, window }))).toEqual([
      { label: 'Alert fired', window: { end: baseTime + 90 * minute } },
      { label: 'Deploy', window: undefined },
    ]);
    const pad = Math.max(90 * minute * 0.02, minute);
    expect(props.domain.end).toBe(baseTime + 90 * minute + pad);

    engine.dispose();
  });

  test('handles an empty result', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(engine, {
      '@block/timeline': {
        rail: {
          from: { '@expr/data_table': [] },
          x1: 'ts',
          label: 'name',
        },
      },
    });

    const root = snapshot.root!;
    expect(root.type).toBe('@element/timeline');
    expect(root.props!.items).toEqual([]);

    engine.dispose();
  });

  test('reads panel props from the variant', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/timeline': {
        tall: {
          id: 'detections_feed',
          title: 'Alerts',
          description: 'Alert transitions.',
          from: { '@expr/data_table': [{ ts: baseTime, name: 'Error burst' }] },
          x: 'ts',
          label: 'name',
        },
      },
    });

    const inspectable = snapshot.root!;
    expect(inspectable.type).toBe('@element/inspectable');
    const panel = inspectable.props!.children as SnapshotNode;
    expect(panel.type).toBe('@element/panel');
    const children = panel.props!.children as { title: SnapshotNode; description: SnapshotNode };
    expect(children.title.props).toMatchObject({ text: 'Alerts' });
    expect(children.description).toMatchObject({
      type: '@element/tooltip',
      props: { content: 'Alert transitions.' },
    });
    engine.dispose();
  });

  describe('rail labels and chips', () => {
    const events = [
      { ts: baseTime, rule: 'workflow_failing', level: 'warning', instance: 'a' },
      { ts: baseTime + 2 * minute, rule: 'workflow_failing', level: 'critical', instance: 'b' },
      { ts: baseTime + 3 * minute, rule: 'new_workspace', level: 'info', instance: 'c' },
    ];

    test('without a pipeline, each labelled event is its own label', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: {
            from: {
              '@expr/data_table': [
                { ts: baseTime, name: 'fired', caption: 'workflow_failing', level: 'warning' },
                { ts: baseTime + minute, name: 'resolved', caption: null, level: 'neutral' },
              ],
            },
            x1: 'ts',
            label: 'name',
            severity: 'level',
            labels: { text: 'caption' },
          },
        },
      });
      const props = snapshot.root!.props as unknown as ElementTimelineInput;
      expect(props.labels).toEqual([
        { index: 0, t: baseTime, text: 'workflow_failing', severity: 'warning', events: [0] },
      ] satisfies TimelineLabel[]);
      expect(props.chips).toBeUndefined();
      engine.dispose();
    });

    test('a grouping pipeline yields labels and chips covering their events', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: {
            from: { '@expr/data_table': events },
            x1: 'ts',
            label: 'instance',
            severity: 'level',
            labels: {
              pipeline: [
                {
                  '@expr/query': {
                    select: [{ as: { rule: 'rule', n: 'count()' } }],
                    group_by: 'rule',
                    order_by: { by: { rule: 'desc' } },
                  },
                },
              ],
              text: 'rule',
              count: 'n',
              on: 'rule',
            },
            chips: {
              pipeline: [
                {
                  '@expr/query': {
                    select: [{ as: { rule: 'rule', n: 'count()' } }],
                    group_by: 'rule',
                    order_by: { by: { rule: 'asc' } },
                  },
                },
              ],
              label: 'rule',
              count: 'n',
            },
          },
        },
      });
      const props = snapshot.root!.props as unknown as ElementTimelineInput;
      // Table order is kept: the labels pipeline sorts descending.
      expect(props.labels).toEqual([
        {
          index: 0,
          t: baseTime,
          text: 'workflow_failing',
          severity: 'critical',
          count: 2,
          events: [0, 1],
        },
        {
          index: 1,
          t: baseTime + 3 * minute,
          text: 'new_workspace',
          severity: 'info',
          count: 1,
          events: [2],
        },
      ] satisfies TimelineLabel[]);
      // `on` defaults to the chip's `label` column.
      expect(props.chips).toEqual([
        { index: 0, label: 'new_workspace', severity: 'info', count: 1, events: [2] },
        { index: 1, label: 'workflow_failing', severity: 'critical', count: 2, events: [0, 1] },
      ] satisfies TimelineChip[]);
      engine.dispose();
    });

    test('x1/x2 narrow a label to the events inside its span', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: {
            from: { '@expr/data_table': events },
            x1: 'ts',
            label: 'instance',
            severity: 'level',
            labels: {
              pipeline: [
                {
                  '@expr/query': {
                    select: [{ as: { rule: 'rule', start: 'max(ts)', end: 'max(ts)' } }],
                    where: "rule = 'workflow_failing'",
                    group_by: 'rule',
                  },
                },
              ],
              text: 'rule',
              on: 'rule',
              x1: 'start',
              x2: 'end',
            },
          },
        },
      });
      const props = snapshot.root!.props as unknown as ElementTimelineInput;
      expect(props.labels?.map((l) => ({ text: l.text, events: l.events }))).toEqual([
        { text: 'workflow_failing', events: [1] },
      ]);
      engine.dispose();
    });
  });

  describe('rail fy rows', () => {
    const events = [
      { ts: baseTime, rule: 'latency', level: 'critical', kind: 'Alerts' },
      { ts: baseTime + minute, rule: 'config', level: 'neutral', kind: 'Changes' },
      { ts: baseTime + 2 * minute, rule: 'latency', level: 'warning', kind: 'Alerts' },
      { ts: baseTime + 3 * minute, rule: 'latency', level: 'neutral', kind: 'Changes' },
    ];
    const labels = {
      pipeline: [
        {
          '@expr/query': {
            select: [{ as: { rule: 'rule', n: 'count()' } }],
            group_by: 'rule',
            order_by: { by: { rule: 'asc' } },
          },
        },
      ],
      text: 'rule',
      count: 'n',
      on: 'rule',
    };

    test('groups events into rows and runs the labels pipeline once per row', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: {
            from: { '@expr/data_table': events },
            x1: 'ts',
            label: 'rule',
            severity: 'level',
            fy: 'kind',
            labels,
          },
        },
      });
      const props = snapshot.root!.props as unknown as ElementTimelineInput;
      expect(props.fy).toEqual({ rows: ['Alerts', 'Changes'], axis: true });
      expect(props.items.map((item) => [item.index, item.row])).toEqual([
        [0, 0],
        [1, 1],
        [2, 0],
        [3, 1],
      ]);
      // `latency` has events in both rows: each row gets its own caption with its own count.
      expect(props.labels).toEqual([
        {
          index: 0,
          t: baseTime,
          text: 'latency',
          severity: 'critical',
          count: 2,
          events: [0, 2],
          row: 0,
        },
        {
          index: 1,
          t: baseTime + minute,
          text: 'config',
          severity: 'neutral',
          count: 1,
          events: [1],
          row: 1,
        },
        {
          index: 2,
          t: baseTime + 3 * minute,
          text: 'latency',
          severity: 'neutral',
          count: 1,
          events: [3],
          row: 1,
        },
      ] satisfies TimelineLabel[]);
      engine.dispose();
    });

    test('scales.fy sets the rows, their order, the titles, and the row height', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: {
            from: { '@expr/data_table': events },
            x1: 'ts',
            label: 'rule',
            fy: 'kind',
            scales: { fy: { domain: ['Deploys', 'Alerts'], axis: false, row_height: '20r' } },
            labels: { text: 'rule' },
          },
        },
      });
      const props = snapshot.root!.props as unknown as ElementTimelineInput;
      expect(props.fy).toEqual({ rows: ['Deploys', 'Alerts'], axis: false, rowHeight: 80 });
      // Events and their own captions outside the domain are omitted.
      expect(props.items.map((item) => [item.index, item.row])).toEqual([
        [0, 1],
        [2, 1],
      ]);
      expect(props.labels?.map((label) => [label.index, label.row])).toEqual([
        [0, 1],
        [2, 1],
      ]);
      engine.dispose();
    });
  });

  describe('links', () => {
    const events = [
      { ts: baseTime, rule: 'workflow_failing', level: 'warning', instance: 'a' },
      { ts: baseTime + 2 * minute, rule: 'workflow_failing', level: 'critical', instance: 'b' },
      { ts: baseTime + 3 * minute, rule: 'new_workspace', level: 'info', instance: 'c' },
    ];
    const byRule = {
      '@expr/query': {
        select: [{ as: { rule: 'rule', n: 'count()' } }],
        group_by: 'rule',
        order_by: { by: { rule: 'desc' } },
      },
    };
    const anchors = (nodes: SnapshotNode[] | undefined) =>
      nodes?.map((node) => ({ type: node.type, to: node.props!.to }));

    test('link desugars one resolved anchor per event and makes no event clickable', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: {
            from: { '@expr/data_table': events },
            x1: 'ts',
            label: 'instance',
            event_trigger: {
              link: { to: { '@expr/handlebars': 'https://example.com/instances/{{instance}}' } },
            },
            labels: { pipeline: [byRule], text: 'rule', on: 'rule' },
          },
        },
      });
      const props = snapshot.root!.props as unknown as ElementTimelineInput;
      const children = props.children as unknown as { itemLinks?: SnapshotNode[] };
      expect(anchors(children.itemLinks)).toEqual([
        { type: '@element/link', to: { url: 'https://example.com/instances/a' } },
        { type: '@element/link', to: { url: 'https://example.com/instances/b' } },
        { type: '@element/link', to: { url: 'https://example.com/instances/c' } },
      ]);
      expect(props.onItemClick).toBeUndefined();
      // Event links do not make captions clickable.
      expect(props.onLabelClick).toBeUndefined();
      engine.dispose();
    });

    test('a labels link trigger desugars one resolved anchor per caption', async () => {
      const engine = await createTestEngine();
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: {
            from: { '@expr/data_table': events },
            x1: 'ts',
            label: 'instance',
            event_trigger: { click: { '@block/drawer': { title: 'Event' } } },
            labels: {
              pipeline: [byRule],
              text: 'rule',
              on: 'rule',
              trigger: {
                link: { to: { '@expr/handlebars': 'https://example.com/rules/{{rule}}' } },
              },
            },
          },
        },
      });
      const props = snapshot.root!.props as unknown as ElementTimelineInput;
      const children = props.children as unknown as { labelLinks?: SnapshotNode[] };
      expect(anchors(children.labelLinks)).toEqual([
        { type: '@element/link', to: { url: 'https://example.com/rules/workflow_failing' } },
        { type: '@element/link', to: { url: 'https://example.com/rules/new_workspace' } },
      ]);
      // Event clicks and caption links use separate interactions.
      expect(props.onItemClick).toBeDefined();
      expect(props.onLabelClick).toBeUndefined();
      engine.dispose();
    });

    test('captions activate their own click trigger, and the block click without one', async () => {
      const engine = await createTestEngine();
      const rail = {
        from: { '@expr/data_table': events },
        x1: 'ts',
        label: 'instance',
        labels: { pipeline: [byRule], text: 'rule', on: 'rule' },
      };
      const withBlockClick = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: { ...rail, event_trigger: { click: { '@block/drawer': { title: 'Event' } } } },
        },
      });
      const withLabelClick = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: {
            ...rail,
            event_trigger: { link: { to: 'https://example.com' } },
            labels: {
              ...rail.labels,
              trigger: { click: { '@block/drawer': { title: 'Rule' } } },
            },
          },
        },
      });
      const clickable = (snapshot: typeof withBlockClick) => {
        const props = snapshot.root!.props as unknown as ElementTimelineInput;
        return {
          item: props.onItemClick !== undefined,
          label: props.onLabelClick !== undefined,
          labelAriaHasPopup: props.labelAriaHasPopup,
        };
      };
      expect(clickable(withBlockClick)).toEqual({
        item: true,
        label: true,
        labelAriaHasPopup: 'dialog',
      });
      expect(clickable(withLabelClick)).toEqual({
        item: false,
        label: true,
        labelAriaHasPopup: 'dialog',
      });
      engine.dispose();
    });

    test('a peek trigger gives events and captions a link and an activation', async () => {
      const engine = await createTestEngine();
      const peek = (field: string, title: string) => ({
        peek: {
          link: { to: { '@expr/handlebars': `https://example.com/{{${field}}}` } },
          click: { '@block/drawer': { title } },
        },
      });
      const snapshot = await renderUnwrappedAndSettle(engine, {
        '@block/timeline': {
          rail: {
            from: { '@expr/data_table': events },
            x1: 'ts',
            label: 'instance',
            event_trigger: peek('instance', 'Event'),
            labels: {
              pipeline: [byRule],
              text: 'rule',
              on: 'rule',
              trigger: peek('rule', 'Rule'),
            },
          },
        },
      });
      const props = snapshot.root!.props as unknown as ElementTimelineInput;
      const children = props.children as unknown as {
        itemLinks?: SnapshotNode[];
        labelLinks?: SnapshotNode[];
      };
      expect({
        items: anchors(children.itemLinks)?.map((anchor) => anchor.to),
        labels: anchors(children.labelLinks)?.map((anchor) => anchor.to),
        itemClick: props.onItemClick !== undefined,
        labelClick: props.onLabelClick !== undefined,
        itemAriaHasPopup: props.itemAriaHasPopup,
        labelAriaHasPopup: props.labelAriaHasPopup,
      }).toEqual({
        items: [
          { url: 'https://example.com/a' },
          { url: 'https://example.com/b' },
          { url: 'https://example.com/c' },
        ],
        labels: [
          { url: 'https://example.com/workflow_failing' },
          { url: 'https://example.com/new_workspace' },
        ],
        itemClick: true,
        labelClick: true,
        itemAriaHasPopup: 'dialog',
        labelAriaHasPopup: 'dialog',
      });
      engine.dispose();
    });
  });
});

test('retains tall configuration across label changes and updates it when compact changes', async () => {
  const engine = await createTestEngine();
  const from = { '@expr/data_table': [{ ts: 1, name: 'first', other: 'second' }] };
  try {
    const render = (label: string, compact: boolean) =>
      renderUnwrappedAndSettle(engine, {
        '@block/timeline': { tall: { from, x1: 'ts', label, compact } },
      });
    const first = await render('name', false);
    const second = await render('other', false);
    expect(second.root!.props!.tall).toBe(first.root!.props!.tall);
    expect(second.root!.props!.items).toMatchObject([{ label: 'second' }]);
    const compact = await render('other', true);
    expect(compact.root!.props!.tall).toEqual({ compact: true, rowHeight: '1', cap: 8 });
  } finally {
    engine.dispose();
  }
});
