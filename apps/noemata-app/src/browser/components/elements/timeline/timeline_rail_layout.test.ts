import { describe, expect, test } from 'vitest';
import type { TimelineLabel } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import {
  RAIL_LAYOUT,
  connectorAnchors,
  labelTop,
  labelZoneBounds,
  layoutRail,
  layoutRailLabels,
  measureRailLabels,
  railLabelCaption,
  rowCapacity,
} from './timeline_rail_layout.ts';

const T0 = new Date('2026-08-21T14:00:00Z').getTime();
const MINUTE = 60_000;
const DOMAIN = { start: T0, end: T0 + 180 * MINUTE };
const WIDTH = 720;
/** Row cap that never bounds the layout in the tests below. */
const AMPLE = { above: 8, below: 8 };

function label(partial: Partial<TimelineLabel> & { index: number; t: number }): TimelineLabel {
  return { text: 'Event', severity: 'neutral', events: [partial.index], ...partial };
}

/** Fixed-width measure so placements are deterministic. */
const measure = (text: string) => text.length * 6;
const asIs = (text: string) => text;

function layout(labels: TimelineLabel[], caps = AMPLE) {
  return layoutRailLabels(measureRailLabels(labels, measure, asIs), DOMAIN, WIDTH, caps);
}

describe('rowCapacity', () => {
  test('returns zero below the height needed for one label', () => {
    const { railGap, labelH, rowStep } = RAIL_LAYOUT;
    expect(rowCapacity(0)).toBe(0);
    expect(rowCapacity(railGap + labelH - 1)).toBe(0);
    expect(rowCapacity(railGap + labelH)).toBe(1);
    expect(rowCapacity(railGap + labelH + rowStep)).toBe(2);
  });
});

describe('labelTop and connectorAnchors', () => {
  test('above labels tier upward from the rail; below labels tier downward', () => {
    const railY = 60;
    const above = { side: 'above' as const, tier: 0 };
    const below = { side: 'below' as const, tier: 0 };
    expect(labelTop(above, railY)).toBe(60 - RAIL_LAYOUT.railGap - RAIL_LAYOUT.labelH);
    expect(labelTop(below, railY)).toBe(60 + RAIL_LAYOUT.railGap);
  });

  test('connector runs from label edge into the corridor and down to the rail', () => {
    const railY = 60;
    const placement = {
      label: label({ index: 0, t: T0, text: 'x' }),
      caption: 'x',
      width: 40,
      xEvent: 300,
      left: 280,
      tier: 0,
      side: 'above' as const,
    };
    const a = connectorAnchors(placement, railY, new Map([[0, 300]]));
    expect(a.groundXs).toEqual([300]);
    expect(a.labelX).toBe(300);
    expect(a.labelEdgeY).toBe(labelTop(placement, railY) + RAIL_LAYOUT.labelH);
    expect(a.corridorY).toBe(a.labelEdgeY + RAIL_LAYOUT.stepOffset);
    expect(a.groundY).toBe(railY - RAIL_LAYOUT.connectorInset);
  });

  test('connector drops to every covered event on the strip, once per pixel', () => {
    const placement = {
      label: label({ index: 0, t: T0, text: 'x', events: [4, 1, 2, 3, 9] }),
      caption: 'x',
      width: 40,
      xEvent: 100,
      left: 280,
      tier: 0,
      side: 'above' as const,
    };
    // Event 9 is off the strip; events 2 and 3 share a pixel.
    const eventXs = new Map([
      [1, 100],
      [2, 250.2],
      [3, 250.4],
      [4, 520],
      [7, 600],
    ]);
    const a = connectorAnchors(placement, 60, eventXs);
    expect({ groundXs: a.groundXs, corridor: [a.corridorLeft, a.corridorRight] }).toEqual({
      groundXs: [100, 250.4, 520],
      corridor: [100, 520],
    });
  });

  test('connector drops at the label moment when no covered event is on the strip', () => {
    const placement = {
      label: label({ index: 0, t: T0, text: 'x', events: [9] }),
      caption: 'x',
      width: 40,
      xEvent: 100,
      left: 280,
      tier: 0,
      side: 'above' as const,
    };
    const a = connectorAnchors(placement, 60, new Map());
    expect({ groundXs: a.groundXs, corridor: [a.corridorLeft, a.corridorRight] }).toEqual({
      groundXs: [100],
      corridor: [100, 300],
    });
  });
});

describe('labelZoneBounds', () => {
  test('reports null on a side with no rows', () => {
    const { above, below } = labelZoneBounds({ tiersAbove: 0, tiersBelow: 0 }, 60);
    expect(above).toBeNull();
    expect(below).toBeNull();
  });

  test('reports the outermost edge of the label zone on each side', () => {
    const { above, below } = labelZoneBounds({ tiersAbove: 2, tiersBelow: 1 }, 60);
    expect(above).toBe(60 - RAIL_LAYOUT.railGap - RAIL_LAYOUT.labelH - RAIL_LAYOUT.rowStep);
    expect(below).toBe(60 + RAIL_LAYOUT.railGap + RAIL_LAYOUT.labelH);
  });
});

describe('measureRailLabels', () => {
  test('sizes each caption plus horizontal padding, keeping priority order', () => {
    const labels = measureRailLabels(
      [
        label({ index: 1, t: T0 + MINUTE, text: 'b' }),
        label({ index: 0, t: T0, text: 'a much longer annotation' }),
      ],
      measure,
      asIs,
    );
    expect(labels.map((measured) => measured.label.index)).toEqual([1, 0]);
    expect(labels[1].width).toBe(
      'a much longer annotation'.length * 6 +
        RAIL_LAYOUT.labelPadLeft +
        RAIL_LAYOUT.labelPadRight +
        RAIL_LAYOUT.labelBorder * 2,
    );
  });

  test('suffixes the count when a label stands for several events', () => {
    expect(
      railLabelCaption(label({ index: 0, t: T0, text: 'workflow_failing', count: 6 }), asIs),
    ).toBe('workflow_failing ×6');
    expect(railLabelCaption(label({ index: 0, t: T0, text: 'deploy', count: 1 }), asIs)).toBe(
      'deploy',
    );
  });

  test('suffixes the count to the display text', () => {
    expect(
      railLabelCaption(label({ index: 0, t: T0, text: 'a/b', count: 2 }), (text) => text.slice(2)),
    ).toBe('b ×2');
  });
});

describe('layoutRailLabels', () => {
  test('a lone label lands on tier 0 above with zero shift', () => {
    const { placements, tiersAbove, tiersBelow, dropped } = layout([
      label({ index: 0, t: T0 + 90 * MINUTE, text: 'alert' }),
    ]);
    expect(placements.map((p) => [p.side, p.tier])).toEqual([['above', 0]]);
    expect(tiersAbove).toBe(1);
    expect(tiersBelow).toBe(0);
    expect(dropped).toEqual([]);
  });

  test('balances two colliding labels across sides at the same tier', () => {
    const { placements, tiersAbove, tiersBelow } = layout([
      label({ index: 0, t: T0 + 60 * MINUTE, text: 'first label' }),
      label({ index: 1, t: T0 + 62 * MINUTE, text: 'second label' }),
    ]);
    expect(placements.map((p) => [p.side, p.tier])).toEqual([
      ['above', 0],
      ['below', 0],
    ]);
    expect(tiersAbove).toBe(1);
    expect(tiersBelow).toBe(1);
  });

  test('slides when both sides at tier 0 are already occupied nearby', () => {
    const { placements } = layout([
      label({ index: 0, t: T0 + 60 * MINUTE, text: 'a' }),
      label({ index: 1, t: T0 + 61 * MINUTE, text: 'b' }),
      label({ index: 2, t: T0 + 62 * MINUTE, text: 'c' }),
    ]);
    expect(placements[0]).toMatchObject({ side: 'above', tier: 0 });
    expect(placements[1]).toMatchObject({ side: 'below', tier: 0 });
    expect(placements[2].tier).toBe(0);
  });

  test('reuses a row once the previous label on it has ended', () => {
    const { placements } = layout([
      label({ index: 0, t: T0 + 10 * MINUTE, text: 'aa' }),
      label({ index: 1, t: T0 + 170 * MINUTE, text: 'bb' }),
    ]);
    expect(placements.map((p) => [p.side, p.tier])).toEqual([
      ['above', 0],
      ['above', 0],
    ]);
  });

  test('clamps label rects to the strip edges', () => {
    const { placements } = layout([
      label({ index: 0, t: T0, text: 'left edge label' }),
      label({ index: 1, t: T0 + 180 * MINUTE, text: 'right edge label' }),
    ]);
    expect(placements[0].left).toBe(0);
    expect(placements[1].left + placements[1].width).toBe(WIDTH);
  });

  test('narrows a long label to labelMaxW', () => {
    const { placements } = layout([
      label({ index: 0, t: T0 + 90 * MINUTE, text: 'x'.repeat(WIDTH) }),
    ]);
    expect(placements.map((p) => p.width)).toEqual([RAIL_LAYOUT.labelMaxW]);
  });

  test('narrows a label to the strip width when the strip is narrower than labelMaxW', () => {
    const narrow = 100;
    const { placements } = layoutRailLabels(
      measureRailLabels(
        [label({ index: 0, t: T0 + 90 * MINUTE, text: 'x'.repeat(50) })],
        measure,
        asIs,
      ),
      DOMAIN,
      narrow,
      AMPLE,
    );
    expect(placements.map((p) => ({ left: p.left, width: p.width }))).toEqual([
      { left: 0, width: narrow },
    ]);
  });

  test('records event x separately from label left, for the connector routing', () => {
    const { placements } = layout([label({ index: 0, t: T0 + 90 * MINUTE, text: 'edge label' })]);
    expect(placements[0].xEvent).toBeCloseTo(((90 * MINUTE) / (180 * MINUTE)) * WIDTH, 5);
  });

  test('drops labels when neither above nor below have room within maxOffset', () => {
    const events = Array.from({ length: 12 }, (_, i) =>
      label({ index: i, t: T0 + 60 * MINUTE + i * MINUTE, text: `label ${i} very long` }),
    );
    const { placements, dropped } = layout(events, { above: 1, below: 1 });
    expect(placements.length + dropped.length).toBe(12);
    expect(dropped.length).toBeGreaterThan(0);
  });

  test('drops every label when both caps are zero', () => {
    const { placements, tiersAbove, tiersBelow, dropped } = layout(
      [label({ index: 0, t: T0 + 10 * MINUTE, text: 'deploy' })],
      { above: 0, below: 0 },
    );
    expect(placements).toEqual([]);
    expect(tiersAbove).toBe(0);
    expect(tiersBelow).toBe(0);
    expect(dropped.map((d) => d.label.index)).toEqual([0]);
  });

  test('places labels in priority order, so a later label takes what is left', () => {
    // The critical label comes first in the table, even though it is later in time.
    const { placements } = layout(
      [
        label({ index: 0, t: T0 + 62 * MINUTE, text: 'critical label' }),
        label({ index: 1, t: T0 + 60 * MINUTE, text: 'info label one' }),
        label({ index: 2, t: T0 + 61 * MINUTE, text: 'info label two' }),
      ],
      { above: 1, below: 0 },
    );
    expect(placements[0]).toMatchObject({ label: { index: 0 }, side: 'above', tier: 0 });
    expect(placements[0].left).toBeCloseTo(placements[0].xEvent - placements[0].width / 2, 5);
  });

  test('fits a later label into a gap left of an earlier one', () => {
    const { placements } = layout(
      [
        label({ index: 0, t: T0 + 120 * MINUTE, text: 'later' }),
        label({ index: 1, t: T0 + 20 * MINUTE, text: 'earlier' }),
      ],
      { above: 1, below: 0 },
    );
    expect(placements.map((p) => p.label.index)).toEqual([0, 1]);
    expect(placements[1].left + placements[1].width).toBeLessThan(placements[0].left);
  });
});

describe('layoutRail', () => {
  const { railGap, labelH, railPad } = RAIL_LAYOUT;
  const rail = (labels: TimelineLabel[], height: number) =>
    layoutRail(measureRailLabels(labels, measure, asIs), DOMAIN, WIDTH, height);
  /** Four labels at one moment: a row holds three (centred, right, left), the fourth needs another. */
  const stacked = (side?: 'above' | 'below') =>
    [0, 1, 2, 3].map((index) =>
      label({ index, t: T0 + 60 * MINUTE, text: `label ${index}`, ...(side && { side }) }),
    );

  test('puts a bare rail at the bottom of the strip', () => {
    expect(rail([], 80).railY).toBe(80 - railPad);
  });

  test('puts free labels above a bottom rail, which stays put as the rows change', () => {
    const { labels, railY } = rail(stacked(), 120);
    expect(labels.placements.map((p) => [p.side, p.tier])).toEqual([
      ['above', 0],
      ['above', 0],
      ['above', 0],
      ['above', 1],
    ]);
    expect(railY).toBe(120 - railPad);
    expect(rail(stacked().slice(0, 1), 120).railY).toBe(railY);
  });

  test('drops free labels that fit no row above rather than moving them below', () => {
    const height = railPad + railGap + labelH;
    const { labels } = rail(stacked(), height);
    expect(labels.placements.map((p) => p.side)).toEqual(['above', 'above', 'above']);
    expect(labels.dropped.map((measured) => measured.label.index)).toEqual([3]);
  });

  test('splits the strip at its middle when a label is fixed below', () => {
    const { labels, railY } = rail(
      [
        label({ index: 0, t: T0 + 60 * MINUTE, text: 'up' }),
        label({ index: 1, t: T0 + 62 * MINUTE, text: 'down', side: 'below' }),
      ],
      120,
    );
    expect(labels.placements.map((p) => [p.label.text, p.side])).toEqual([
      ['up', 'above'],
      ['down', 'below'],
    ]);
    expect(railY).toBe(60);
  });

  test('puts the rail at the top when every label is fixed below', () => {
    const { labels, railY } = rail(stacked('below'), 120);
    expect(labels.tiersAbove).toBe(0);
    expect(labels.tiersBelow).toBe(2);
    expect(railY).toBe(railPad);
  });
});
