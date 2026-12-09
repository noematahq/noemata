/**
 * Fetches OpenAI model prices from LiteLLM's model price catalog and merges
 * them into the dated Codex price table files:
 * packages/integrations/codex/llm_pricing.json (for review) and
 * packages/integrations/codex/frames/llm_pricing.arrow (shipped with the pack).
 *
 * The script imports standard, fast (`priority`), flex, and ultrafast rates,
 * including cached-input, cache-write, and long-context rates. It checks
 * standard rates against models.dev and reports differences.
 *
 * Compare the changed rows with https://developers.openai.com/api/docs/pricing
 * before committing.
 *
 * Usage:
 *   node apps/dev-cli/scripts/update_codex_pricing.ts
 *   node apps/dev-cli/scripts/update_codex_pricing.ts --arrow-only
 *
 * `--arrow-only` fetches nothing and rebuilds the Arrow table from the
 * committed llm_pricing.json.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dateDay, float64, int32, tableFromArrays, tableToIPC, utf8 } from '@uwdata/flechette';
import {
  isCodexModel,
  mergePriceHistory,
  ratesFromLiteLLM,
  SERVICE_TIERS,
  standardRateMismatches,
  type CurrentPrice,
  type LiteLLMEntry,
  type ModelsDevCost,
  type PriceRow,
  type ServiceTier,
} from './codex_pricing.ts';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const OUTPUT = path.join(ROOT, 'packages/integrations/codex/llm_pricing.json');
const OUTPUT_ARROW = path.join(ROOT, 'packages/integrations/codex/frames/llm_pricing.arrow');

const LITELLM_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const MODELS_DEV_URL = 'https://models.dev/api.json';
const TIMEOUT_MS = 60_000;

interface PricingOutput {
  $comment: string;
  currency: 'USD';
  unit: 'per 1M tokens';
  rows: PriceRow[];
}

interface ModelsDevModel {
  cost?: ModelsDevCost;
}

async function fetchJSON<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}: ${url}`);
  }
  return res.json() as Promise<T>;
}

function readOutput(): PricingOutput {
  return JSON.parse(readFileSync(OUTPUT, 'utf8')) as PricingOutput;
}

function writeArrow(rows: readonly PriceRow[]): void {
  const date = (value: string | null) => (value === null ? null : new Date(`${value}T00:00:00Z`));
  const table = tableFromArrays(
    {
      model: rows.map((row) => row.model),
      service_tier: rows.map((row) => row.service_tier),
      valid_from: rows.map((row) => date(row.valid_from)),
      valid_until: rows.map((row) => date(row.valid_until)),
      input: rows.map((row) => row.input),
      cached_input: rows.map((row) => row.cached_input),
      cache_write: rows.map((row) => row.cache_write),
      output: rows.map((row) => row.output),
      long_context_above_input_tokens: rows.map((row) => row.long_context_above_input_tokens),
      long_input: rows.map((row) => row.long_input),
      long_cached_input: rows.map((row) => row.long_cached_input),
      long_cache_write: rows.map((row) => row.long_cache_write),
      long_output: rows.map((row) => row.long_output),
    },
    {
      types: {
        model: utf8(),
        service_tier: utf8(),
        valid_from: dateDay(),
        valid_until: dateDay(),
        input: float64(),
        cached_input: float64(),
        cache_write: float64(),
        output: float64(),
        long_context_above_input_tokens: int32(),
        long_input: float64(),
        long_cached_input: float64(),
        long_cache_write: float64(),
        long_output: float64(),
      },
    },
  );
  const bytes = tableToIPC(table, { format: 'file' });
  if (!bytes) {
    throw new Error('tableToIPC returned null');
  }
  writeFileSync(OUTPUT_ARROW, bytes);
}

async function main(): Promise<void> {
  if (process.argv.includes('--arrow-only')) {
    const { rows } = readOutput();
    writeArrow(rows);
    process.stderr.write(`Wrote ${rows.length} rows to ${path.relative(ROOT, OUTPUT_ARROW)}\n`);
    return;
  }

  const [litellm, modelsDev] = await Promise.all([
    fetchJSON<Record<string, LiteLLMEntry>>(LITELLM_URL),
    fetchJSON<{ openai?: { models?: Record<string, ModelsDevModel> } }>(MODELS_DEV_URL),
  ]);
  const openaiModels = new Map(Object.entries(modelsDev.openai?.models ?? {}));
  const current: CurrentPrice[] = Object.entries(litellm)
    .filter(([name, entry]) => isCodexModel(name, entry))
    .flatMap(([model, entry]) =>
      (Object.keys(SERVICE_TIERS) as ServiceTier[]).flatMap((tier) => {
        const rates = ratesFromLiteLLM(entry, tier);
        return rates === null ? [] : [{ model, service_tier: tier, rates }];
      }),
    );

  const mismatches = standardRateMismatches(
    current,
    new Map(
      [...openaiModels].flatMap(([model, entry]) =>
        entry.cost === undefined ? [] : [[model, entry.cost] as const],
      ),
    ),
  );
  if (mismatches.length > 0) {
    throw new Error(
      `LiteLLM and models.dev disagree on standard rates; check the OpenAI pricing page:\n${mismatches.join('\n')}`,
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  const previous = readOutput().rows;
  const rows = mergePriceHistory(previous, current, today);
  const output: PricingOutput = {
    $comment:
      'Source: LiteLLM model price catalog. Rates are USD per 1M tokens. ' +
      'valid_from is inclusive and valid_until is exclusive; null bounds are open.',
    currency: 'USD',
    unit: 'per 1M tokens',
    rows,
  };
  writeFileSync(OUTPUT, JSON.stringify(output, null, 2) + '\n');
  writeArrow(rows);

  const before = new Set(previous.map((row) => JSON.stringify(row)));
  for (const row of rows.filter((row) => !before.has(JSON.stringify(row)))) {
    process.stderr.write(
      `changed: ${row.model} ${row.service_tier} from ${row.valid_from ?? 'the start'}` +
        `${row.valid_until === null ? '' : ` until ${row.valid_until}`}: ` +
        `input ${row.input}, cached ${row.cached_input}, cache write ${row.cache_write}, output ${row.output}\n`,
    );
  }
  process.stderr.write(`Wrote ${rows.length} rows to ${path.relative(ROOT, OUTPUT)} + .arrow\n`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
