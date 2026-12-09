// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { hierarchy, treemap, type HierarchyRectangularNode } from 'd3-hierarchy';
import type { HierarchyNode } from '@noemata/frames/shared/blocks/nodes/blocks/hierarchy/hierarchy_node.ts';
import { categoricalColorValue } from '@noemata/frames/shared/blocks/runtime/categorical_palette.ts';
import { buildColorContext } from './color_context.ts';

/** A laid-out two-group hierarchy, the shape a donut/treemap renders. */
function layout(): HierarchyRectangularNode<HierarchyNode> {
  const root: HierarchyNode = {
    id: 'root',
    name: 'root',
    value: 0,
    children: [
      { id: 'root/fable', name: 'fable', value: 2 },
      { id: 'root/opus', name: 'opus', value: 1 },
    ],
  };
  return treemap<HierarchyNode>().size([100, 100])(
    hierarchy(root, (node) => node.children).sum((node) => node.value),
  );
}

describe('buildColorContext', () => {
  it('applies a resolved domain + range, which is what a shared colour scale supplies', () => {
    // Regression: the resolver used to merge a default `scheme` alongside the
    // range, and Plot throws on a scheme + range pair — so every shared-scale
    // hierarchy failed to render.
    const context = buildColorContext(
      layout(),
      false,
      {
        type: 'categorical',
        domain: ['fable', 'opus'],
        range: [categoricalColorValue(0), categoricalColorValue(1)],
      },
      { colorMode: 'light' },
    );

    expect(context.legend).toEqual([
      { label: 'fable', text: 'fable', color: categoricalColorValue(0) },
      { label: 'opus', text: 'opus', color: categoricalColorValue(1) },
    ]);
  });

  it('an explicit range wins over an authored scheme instead of throwing', () => {
    const context = buildColorContext(
      layout(),
      false,
      {
        type: 'categorical',
        scheme: 'set2',
        domain: ['fable', 'opus'],
        range: [categoricalColorValue(0), categoricalColorValue(1)],
      },
      { colorMode: 'light' },
    );

    expect(context.legend.map((entry) => entry.color)).toEqual([
      categoricalColorValue(0),
      categoricalColorValue(1),
    ]);
  });

  it('falls back to Plot’s own categorical default when nothing is authored', () => {
    const context = buildColorContext(layout(), false, undefined, { colorMode: 'light' });
    // Plot's default categorical scheme is observable10 — the ramp the
    // `chart.categorical.*` tokens mirror — so groups get concrete hexes.
    expect(context.legend.map((entry) => entry.label)).toEqual(['fable', 'opus']);
    for (const entry of context.legend) {
      expect(entry.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});
