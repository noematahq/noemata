import { describe, expect, test } from 'vitest';
import { chartPaletteEntryValue } from '@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palettes.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { createTestEngine, renderUnwrappedAndSettle } from '../../testing/create_test_engine.ts';

/**
 * A `range: { palette }` names a semantic palette instead of listing colours,
 * and resolves to concrete theme tokens matched to the domain by entry name.
 * `@block/plot` has always resolved it; the hierarchy families
 * (`@block/treemap` / `@block/arc` / `@block/waffle`) share the resolution now
 * that they share the colour-scale vocabulary, so a renderer downstream never
 * sees an unresolved palette reference.
 */
function wrap(block: Block): Block {
  return {
    '@block/context': {
      extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1_000_000 } } },
      block,
    },
  } as unknown as Block;
}

const SEVERITY_ROWS = [
  { Severity: 'error', v: 3 },
  { Severity: 'warn', v: 2 },
];

function colorScaleOf(props: unknown) {
  return (props as { colorScale?: { domain?: string[]; range?: string[] } }).colorScale;
}

describe('hierarchy colour palette', () => {
  test('@block/treemap resolves a named palette against its authored domain', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      wrap({
        '@block/treemap': {
          from: { '@expr/data_table': SEVERITY_ROWS },
          group: 'Severity',
          value: 'v',
          scales: { color: { domain: ['error', 'warn'], range: { palette: 'severity' } } },
        },
      } as unknown as Block),
    );

    expect(snapshot.root!.type).toBe('@element/treemap');
    expect(colorScaleOf(snapshot.root!.props)).toMatchObject({
      domain: ['error', 'warn'],
      range: [
        chartPaletteEntryValue('severity', 'error'),
        chartPaletteEntryValue('severity', 'warn'),
      ],
    });
    engine.dispose();
  });

  test('an omitted domain takes the palette’s own entry order', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      wrap({
        '@block/treemap': {
          from: { '@expr/data_table': SEVERITY_ROWS },
          group: 'Severity',
          value: 'v',
          scales: { color: { range: { palette: 'signal' } } },
        },
      } as unknown as Block),
    );

    expect(colorScaleOf(snapshot.root!.props)).toMatchObject({
      domain: ['logs', 'metrics', 'traces'],
      range: [
        chartPaletteEntryValue('signal', 'logs'),
        chartPaletteEntryValue('signal', 'metrics'),
        chartPaletteEntryValue('signal', 'traces'),
      ],
    });
    engine.dispose();
  });

  test('a concrete range still passes straight through', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderUnwrappedAndSettle(
      engine,
      wrap({
        '@block/treemap': {
          from: { '@expr/data_table': SEVERITY_ROWS },
          group: 'Severity',
          value: 'v',
          scales: { color: { domain: ['error', 'warn'], range: ['#f00', '#ff0'] } },
        },
      } as unknown as Block),
    );

    expect(colorScaleOf(snapshot.root!.props)).toMatchObject({
      domain: ['error', 'warn'],
      range: ['#f00', '#ff0'],
    });
    engine.dispose();
  });
});
