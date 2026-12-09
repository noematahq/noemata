// @vitest-environment happy-dom
import { afterEach, expect, test } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { RailLabelLayout, RailLabelPlacement } from './timeline_rail_layout.ts';
import { RailConnectors } from './timeline_rail_connectors.tsx';

afterEach(() => {
  cleanup();
});

function placement(index: number, left: number, events: number[]): RailLabelPlacement {
  return {
    label: { index, t: 0, text: `label ${index}`, severity: 'info', events },
    caption: `label ${index}`,
    width: 40,
    xEvent: left + 20,
    left,
    tier: 0,
    side: 'above',
  };
}

const LAYOUT: RailLabelLayout = {
  placements: [placement(0, 0, [0, 2]), placement(1, 100, [1]), placement(2, 200, [3])],
  tiersAbove: 1,
  tiersBelow: 0,
  dropped: [],
};
const EVENT_XS = new Map([
  [0, 20],
  [1, 120],
  [2, 180],
  [3, 220],
]);

/** The x of each connector line with its stroke, in paint order. */
function paintOrder(container: HTMLElement): string[] {
  return [...container.querySelectorAll('line')].map((line) => {
    const stroke = line.closest('g[stroke]')?.getAttribute('stroke') ?? '';
    const name = stroke.replace('var(--chakra-colors-', '').replace(')', '');
    return `${name} ${line.getAttribute('x1')}→${line.getAttribute('x2')}`;
  });
}

test('draws the highlighted connectors after the others', () => {
  const { container } = render(
    <RailConnectors
      layout={LAYOUT}
      railY={60}
      eventXs={EVENT_XS}
      highlighted={new Set([0])}
      dimmed={new Set()}
    />,
  );
  expect(paintOrder(container)).toEqual([
    'border-emphasized 120→120',
    'border-emphasized 120→120',
    'border-emphasized 220→220',
    'border-emphasized 220→220',
    'bg 120→120',
    'bg 220→220',
    'border-emphasized 120→120',
    'border-emphasized 220→220',
    'fg-muted 20→20',
    'fg-muted 20→180',
    'bg 20→20',
    'bg 180→180',
    'fg-muted 20→20',
    'fg-muted 180→180',
  ]);
});
