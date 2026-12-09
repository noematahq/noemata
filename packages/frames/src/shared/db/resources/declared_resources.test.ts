import { describe, expect, it } from 'vitest';
import {
  evaluatedKindEntry,
  resourceEntryParts,
  rollupVariants,
  splitVariantName,
  variantName,
} from './declared_resources.ts';

describe('rollupVariants', () => {
  it('selects a dividing finer variant and sorts invalid grains last', () => {
    const variants = rollupVariants({
      dimensions: ['ServiceName'],
      measures: ['Requests'],
      where: 'IsEntrySpan',
      variants: {
        hour: { grain: '1h', retention: '400d' },
        '10m': { grain: '10m' },
        '1m': { grain: '1m', retention: '30d' },
        '90s': { grain: '90s' },
      },
    });
    expect(
      variants.map(({ key, finer, rollup }) => [
        key,
        finer ?? null,
        rollup.grain,
        rollup.where ?? null,
      ]),
    ).toEqual([
      ['1m', null, '1m', 'IsEntrySpan'],
      ['10m', '1m', '10m', 'IsEntrySpan'],
      ['hour', '10m', '1h', 'IsEntrySpan'],
      ['90s', null, '90s', 'IsEntrySpan'],
    ]);
  });
});

describe('variant names', () => {
  it('builds and parses variant resource names', () => {
    const name = variantName('@frames/a/b.resources.json#red', '1m');
    expect({
      name,
      split: splitVariantName(name),
      entry: splitVariantName('@frames/a#red'),
    }).toEqual({
      name: '@frames/a/b.resources.json#red/1m',
      split: { entry: '@frames/a/b.resources.json#red', variant: '1m' },
      entry: { entry: '@frames/a#red', variant: undefined },
    });
  });
});

describe('evaluatedKindEntry', () => {
  it('rebuilds the kind entry that resourceEntryParts splits', () => {
    const entries = [
      { column: { table: 'logs', expression: 'Pod', index: 'bloom_filter' as const } },
      { projection: { table: 'logs', order_by: ['Pod'], async: true } },
      {
        rollup: {
          from: 'logs',
          dimensions: ['Pod'],
          measures: ['Requests'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    ];
    expect(entries.map((entry) => evaluatedKindEntry(resourceEntryParts(entry)))).toEqual(entries);
  });
});
