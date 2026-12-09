import { describe, expect, test } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import {
  COLOR_SCALE_CONTEXT_KEY,
  createColorScaleAPI,
  type ColorScaleAPI,
} from '../../../runtime/color_scale_context.ts';
import { categoricalColorValue } from '../../../runtime/categorical_palette.ts';
import { createTestEngine, renderUnwrappedAndSettle } from '../../testing/create_test_engine.ts';

/**
 * End-to-end wiring for the shared colour scale: a chart authoring `share`
 * registers its distinct colour values with the frame's `_colorScale`
 * coordinator, then reads back the sorted-union assignment and emits an explicit
 * `domain`/`range` on its element — the same value getting its union-rank colour
 * even when the chart sees only a subset. The coordinator is pre-seeded to stand
 * in for a sibling chart that also shares the key.
 */
function wrap(block: Block, api: ColorScaleAPI): Block {
  return {
    '@block/context': {
      extend: {
        [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1_000_000 } },
        [COLOR_SCALE_CONTEXT_KEY]: { '@expr/literal': api },
      },
      block,
    },
  } as unknown as Block;
}

const CAT_ROWS = [
  { Cat: 'opus', v: 1 },
  { Cat: 'fable', v: 2 },
];

describe('shared colour scale — end to end', () => {
  test('@block/plot with `share` emits union-rank domain + range for its own subset', async () => {
    const api = createColorScaleAPI();
    // A sibling chart under the same key contributed `opus` + a value that sorts
    // last, so the union is [fable, opus, zzz].
    api.add('breakdown', ['opus', 'zzz']);

    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      wrap(
        {
          '@block/plot': {
            bar_y: {
              from: { '@expr/data_table': CAT_ROWS },
              x: 'Cat',
              y: 'v',
              color: 'Cat',
              scales: { color: { share: 'breakdown' } },
            },
          },
        } as unknown as Block,
        api,
      ),
    );

    expect(snapshot.root!.type).toBe('@element/plot');
    const color = (snapshot.root!.props as { color?: { domain?: string[]; range?: string[] } })
      .color;
    // This chart has only fable + opus, but they keep their union ranks (0, 1).
    expect(color?.domain).toEqual(['fable', 'opus']);
    expect(color?.range).toEqual([categoricalColorValue(0), categoricalColorValue(1)]);
    engine.dispose();
  });

  test('@block/plot without `share` leaves the colour scale for Plot to infer', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      wrap(
        {
          '@block/plot': {
            bar_y: {
              from: { '@expr/data_table': CAT_ROWS },
              x: 'Cat',
              y: 'v',
              color: 'Cat',
            },
          },
        } as unknown as Block,
        createColorScaleAPI(),
      ),
    );

    expect(snapshot.root!.type).toBe('@element/plot');
    const color = (snapshot.root!.props as { color?: { domain?: string[]; range?: string[] } })
      .color;
    expect(color?.domain).toBeUndefined();
    expect(color?.range).toBeUndefined();
    engine.dispose();
  });

  test('@block/arc with `share` colours its groups from the shared assignment', async () => {
    const api = createColorScaleAPI();
    api.add('breakdown', ['opus', 'zzz']);

    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      wrap(
        {
          '@block/arc': {
            pie: {
              from: { '@expr/data_table': CAT_ROWS },
              group: 'Cat',
              value: 'v',
              scales: { color: { share: 'breakdown' } },
            },
          },
        } as unknown as Block,
        api,
      ),
    );

    expect(snapshot.root!.type).toBe('@element/arc');
    const colorScale = (
      snapshot.root!.props as { colorScale?: { domain?: string[]; range?: string[] } }
    ).colorScale;
    expect(colorScale?.domain).toEqual(['fable', 'opus']);
    expect(colorScale?.range).toEqual([categoricalColorValue(0), categoricalColorValue(1)]);
    engine.dispose();
  });

  test('@block/treemap with `share` colours its groups from the shared assignment', async () => {
    const api = createColorScaleAPI();
    api.add('breakdown', ['opus', 'zzz']);

    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      wrap(
        {
          '@block/treemap': {
            from: { '@expr/data_table': CAT_ROWS },
            group: 'Cat',
            value: 'v',
            scales: { color: { share: 'breakdown' } },
          },
        } as unknown as Block,
        api,
      ),
    );

    expect(snapshot.root!.type).toBe('@element/treemap');
    const colorScale = (
      snapshot.root!.props as { colorScale?: { domain?: string[]; range?: string[] } }
    ).colorScale;
    expect(colorScale?.domain).toEqual(['fable', 'opus']);
    expect(colorScale?.range).toEqual([categoricalColorValue(0), categoricalColorValue(1)]);
    engine.dispose();
  });
});
