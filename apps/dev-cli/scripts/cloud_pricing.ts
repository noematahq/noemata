/** Builds the dated cloud price table and Arrow file shipped by the `@opentelemetry` pack. */

import { dateDay, float64, tableFromArrays, tableToIPC, utf8 } from '@uwdata/flechette';

export type PriceCategory = 'compute' | 'storage' | 'network';

/** The price of one provider, region, category, and family. */
export interface CurrentPrice {
  provider: string;
  region: string;
  category: PriceCategory;
  family: string;
  unit: 'vCPU-hour' | 'GB-month' | 'GiB';
  price_usd: number;
}

/** A provider's price for a region, category, and family over a validity period. */
export interface PriceRow extends CurrentPrice {
  /** ISO date of the first day the price applies; `null` for the first price of a key. */
  valid_from: string | null;
  /** ISO date of the first day the price no longer applies; `null` for current prices. */
  valid_until: string | null;
}

export interface ProviderMetadata {
  label: string;
}

export interface PricingOutput {
  $comment: string;
  currency: 'USD';
  providers: Record<string, ProviderMetadata>;
  rows: PriceRow[];
}

function priceKey(price: CurrentPrice): string {
  return `${price.provider}|${price.region}|${price.category}|${price.family}`;
}

/**
 * Merges fetched prices into the history. The first row for a key has no
 * `valid_from`. When a price changes, the old row's exclusive `valid_until`
 * and the new row's inclusive `valid_from` are set to `today`. Rows for keys
 * absent from the fetch remain unchanged.
 */
export function mergePriceHistory(
  history: readonly PriceRow[],
  current: readonly CurrentPrice[],
  today: string,
): PriceRow[] {
  const rows = history.map((row) => ({ ...row }));
  for (const price of current) {
    const key = priceKey(price);
    const rowsOfKey = rows.filter((row) => priceKey(row) === key);
    const open = rowsOfKey.find((row) => row.valid_until === null);
    if (open !== undefined && open.price_usd === price.price_usd && open.unit === price.unit) {
      continue;
    }
    if (open !== undefined) {
      open.valid_until = today;
    }
    rows.push({
      ...price,
      valid_from: rowsOfKey.length === 0 ? null : today,
      valid_until: null,
    });
  }
  return rows.sort(
    (a, b) =>
      a.provider.localeCompare(b.provider) ||
      a.category.localeCompare(b.category) ||
      a.region.localeCompare(b.region) ||
      a.family.localeCompare(b.family) ||
      (a.valid_from ?? '').localeCompare(b.valid_from ?? ''),
  );
}

/** Encodes the rows as the Arrow IPC file the pack ships. */
export function priceTableIPC(output: PricingOutput): Uint8Array {
  const { rows } = output;
  for (const name of new Set(rows.map((row) => row.provider))) {
    if (output.providers[name] === undefined) {
      throw new Error(`Provider "${name}" has no metadata`);
    }
  }

  const date = (value: string | null) => (value === null ? null : new Date(`${value}T00:00:00Z`));
  const table = tableFromArrays(
    {
      provider: rows.map((r) => r.provider),
      region: rows.map((r) => r.region),
      category: rows.map((r) => r.category),
      family: rows.map((r) => r.family),
      unit: rows.map((r) => r.unit),
      price_usd: rows.map((r) => r.price_usd),
      valid_from: rows.map((r) => date(r.valid_from)),
      valid_until: rows.map((r) => date(r.valid_until)),
    },
    {
      types: {
        provider: utf8(),
        region: utf8(),
        category: utf8(),
        family: utf8(),
        unit: utf8(),
        price_usd: float64(),
        valid_from: dateDay(),
        valid_until: dateDay(),
      },
    },
  );
  const bytes = tableToIPC(table, { format: 'file' });
  if (!bytes) {
    throw new Error('tableToIPC returned null');
  }
  return bytes;
}
