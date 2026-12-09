import { readFileSync } from 'node:fs';
import { tableFromIPC } from '@uwdata/flechette';
import { describe, expect, it } from 'vitest';
import {
  mergePriceHistory,
  priceTableIPC,
  type CurrentPrice,
  type PriceRow,
  type PricingOutput,
} from './cloud_pricing.ts';

const E2: CurrentPrice = {
  provider: 'gcp',
  region: 'us-central1',
  category: 'compute',
  family: 'e2-standard',
  unit: 'vCPU-hour',
  price_usd: 0.0219,
};

describe('mergePriceHistory', () => {
  const serialize = (rows: PriceRow[]) =>
    rows.map(
      (row) => `${row.family} ${row.valid_from ?? '-'}..${row.valid_until ?? '-'} ${row.price_usd}`,
    );

  it('starts a key without a lower bound', () => {
    expect(serialize(mergePriceHistory([], [E2], '2026-10-28'))).toEqual([
      'e2-standard -..- 0.0219',
    ]);
  });

  it('keeps the history when the price is unchanged', () => {
    const history = mergePriceHistory([], [E2], '2026-10-28');
    expect(mergePriceHistory(history, [E2], '2026-11-15')).toEqual(history);
  });

  it('closes the current row and opens a new one when the price changes', () => {
    const history = mergePriceHistory([], [E2], '2026-10-28');
    expect(
      serialize(mergePriceHistory(history, [{ ...E2, price_usd: 0.0231 }], '2026-11-15')),
    ).toEqual(['e2-standard -..2026-11-15 0.0219', 'e2-standard 2026-11-15..- 0.0231']);
  });

  it('retains keys that are no longer fetched', () => {
    const history = mergePriceHistory([], [E2], '2026-10-28');
    const n2 = { ...E2, family: 'n2-standard', price_usd: 0.0316 };
    expect(serialize(mergePriceHistory(history, [n2], '2026-11-15'))).toEqual([
      'e2-standard -..- 0.0219',
      'n2-standard -..- 0.0316',
    ]);
  });
});

describe('committed price table', () => {
  const json = JSON.parse(
    readFileSync(
      new URL('../../../packages/integrations/opentelemetry/cloud_pricing.json', import.meta.url),
      'utf8',
    ),
  ) as PricingOutput;
  const arrow = readFileSync(
    new URL(
      '../../../packages/integrations/opentelemetry/frames/cloud_pricing.arrow',
      import.meta.url,
    ),
  );

  it('matches the Arrow file shipped with the pack', () => {
    expect(Buffer.from(priceTableIPC(json)).equals(arrow)).toBe(true);
  });

  it('prices the compute families of each provider', () => {
    const families = [
      ...new Set(
        json.rows
          .filter((row) => row.category === 'compute' && row.valid_until === null)
          .map((row) => `${row.provider} ${row.family}`),
      ),
    ].sort();
    expect(families).toEqual([
      'aws c6i',
      'aws c7i',
      'aws m6i',
      'aws m7i',
      'aws r6i',
      'aws r7i',
      'azure Dsv4',
      'azure Dsv5',
      'azure Esv4',
      'azure Esv5',
      'azure Fsv2',
      'gcp c3-highcpu',
      'gcp c3-highmem',
      'gcp c3-standard',
      'gcp e2-highcpu',
      'gcp e2-highmem',
      'gcp e2-standard',
      'gcp n2-highcpu',
      'gcp n2-highmem',
      'gcp n2-standard',
      'gcp n4-highcpu',
      'gcp n4-highmem',
      'gcp n4-standard',
    ]);
  });

  it('has one current network row per provider', () => {
    const rows = tableFromIPC(arrow, { useDate: true }).toArray();
    const network = rows
      .filter((row) => row.category === 'network' && row.valid_until === null)
      .map((row) => `${row.provider} ${row.region} ${row.family}`)
      .sort();
    expect(network).toEqual([
      'aws us-east-1 inter_zone',
      'azure eastus inter_zone',
      'gcp us-central1 inter_zone',
    ]);
  });

  it('has no overlapping validity periods for a key', () => {
    const periods = new Map<string, PriceRow[]>();
    for (const row of json.rows) {
      const key = `${row.provider}|${row.region}|${row.category}|${row.family}`;
      periods.set(key, [...(periods.get(key) ?? []), row]);
    }
    const overlaps = [...periods].filter(([, rows]) =>
      rows.some((row, i) => {
        const next = rows[i + 1];
        return next !== undefined && row.valid_until !== next.valid_from;
      }),
    );
    expect(overlaps.map(([key]) => key)).toEqual([]);
  });
});
