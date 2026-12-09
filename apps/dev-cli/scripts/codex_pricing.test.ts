import { readFileSync } from 'node:fs';
import { tableFromIPC } from '@uwdata/flechette';
import { describe, expect, it } from 'vitest';
import {
  isCodexModel,
  mergePriceHistory,
  ratesFromLiteLLM,
  standardRateMismatches,
  type CurrentPrice,
  type PriceRates,
  type PriceRow,
} from './codex_pricing.ts';

/** LiteLLM's gpt-6-astra entry, limited to the standard and fast rates. */
const ASTRA = {
  litellm_provider: 'openai',
  mode: 'chat',
  input_cost_per_token: 0.00001,
  cache_read_input_token_cost: 0.000001,
  cache_creation_input_token_cost: 0.0000125,
  output_cost_per_token: 0.00005,
  input_cost_per_token_above_272k_tokens: 0.00002,
  cache_read_input_token_cost_above_272k_tokens: 0.000002,
  cache_creation_input_token_cost_above_272k_tokens: 0.000025,
  output_cost_per_token_above_272k_tokens: 0.000075,
  input_cost_per_token_priority: 0.00002,
  cache_read_input_token_cost_priority: 0.000002,
  cache_creation_input_token_cost_priority: 0.000025,
  output_cost_per_token_priority: 0.0001,
  input_cost_per_token_above_272k_tokens_priority: 0.00004,
  cache_read_input_token_cost_above_272k_tokens_priority: 0.000004,
  cache_creation_input_token_cost_above_272k_tokens_priority: 0.00005,
  output_cost_per_token_above_272k_tokens_priority: 0.00015,
};

const STANDARD: PriceRates = {
  input: 10,
  cached_input: 1,
  cache_write: 12.5,
  output: 50,
  long_context_above_input_tokens: 272_000,
  long_input: 20,
  long_cached_input: 2,
  long_cache_write: 25,
  long_output: 75,
};

describe('ratesFromLiteLLM', () => {
  it('reads per-1M rates for each tier, including long-context rates', () => {
    expect({
      standard: ratesFromLiteLLM(ASTRA, 'standard'),
      fast: ratesFromLiteLLM(ASTRA, 'fast'),
      flex: ratesFromLiteLLM(ASTRA, 'flex'),
    }).toEqual({
      standard: STANDARD,
      fast: {
        input: 20,
        cached_input: 2,
        cache_write: 25,
        output: 100,
        long_context_above_input_tokens: 272_000,
        long_input: 40,
        long_cached_input: 4,
        long_cache_write: 50,
        long_output: 150,
      },
      flex: null,
    });
  });

  it('leaves long-context and cache-write rates empty for a model with one rate', () => {
    expect(
      ratesFromLiteLLM(
        {
          input_cost_per_token: 0.0000011,
          cache_read_input_token_cost: 0.000000275,
          output_cost_per_token: 0.0000044,
        },
        'standard',
      ),
    ).toEqual({
      input: 1.1,
      cached_input: 0.275,
      cache_write: null,
      output: 4.4,
      long_context_above_input_tokens: null,
      long_input: null,
      long_cached_input: null,
      long_cache_write: null,
      long_output: null,
    });
  });
});

describe('isCodexModel', () => {
  it.each([
    ['gpt-6-astra', true],
    ['o4-mini', true],
    ['gpt-5.4-2026-03-05', false],
    ['gpt-realtime-2', false],
    ['gpt-image-2', false],
    ['gpt-5.6', false],
    ['gpt-5.6-sol', true],
  ])('%s → %s', (name, expected) => {
    expect(isCodexModel(name, ASTRA)).toBe(expected);
  });
});

describe('mergePriceHistory', () => {
  const current = (rates: PriceRates): CurrentPrice[] => [
    { model: 'gpt-6-astra', service_tier: 'standard', rates },
  ];
  const serialize = (rows: PriceRow[]) =>
    rows.map((row) => `${row.valid_from ?? '-'}..${row.valid_until ?? '-'} input ${row.input}`);

  it('starts a model without a lower bound', () => {
    expect(serialize(mergePriceHistory([], current(STANDARD), '2026-10-14'))).toEqual([
      '-..- input 10',
    ]);
  });

  it('keeps the history when the rates are unchanged', () => {
    const history = mergePriceHistory([], current(STANDARD), '2026-10-14');
    expect(mergePriceHistory(history, current(STANDARD), '2026-11-01')).toEqual(history);
  });

  it('closes the current row and opens a new one when a rate changes', () => {
    const history = mergePriceHistory([], current(STANDARD), '2026-10-14');
    expect(
      serialize(mergePriceHistory(history, current({ ...STANDARD, input: 8 }), '2026-11-01')),
    ).toEqual(['-..2026-11-01 input 10', '2026-11-01..- input 8']);
  });
});

describe('standardRateMismatches', () => {
  it('lists the standard rates that models.dev reports differently', () => {
    expect(
      standardRateMismatches(
        [{ model: 'gpt-6-astra', service_tier: 'standard', rates: STANDARD }],
        new Map([['gpt-6-astra', { input: 10, output: 50, cache_read: 1.5, cache_write: 12.5 }]]),
      ),
    ).toEqual(['gpt-6-astra cached_input: 1 vs 1.5']);
  });
});

describe('committed price table', () => {
  it('ships an Arrow table with the rows of llm_pricing.json', () => {
    const json = JSON.parse(
      readFileSync(
        new URL('../../../packages/integrations/codex/llm_pricing.json', import.meta.url),
        'utf8',
      ),
    ) as { rows: PriceRow[] };
    const arrow = tableFromIPC(
      readFileSync(
        new URL('../../../packages/integrations/codex/frames/llm_pricing.arrow', import.meta.url),
      ),
    );
    const day = (value: string | null) =>
      value === null ? null : Date.parse(`${value}T00:00:00Z`);
    expect(arrow.toArray()).toEqual(
      json.rows.map((row) => ({
        ...row,
        valid_from: day(row.valid_from),
        valid_until: day(row.valid_until),
      })),
    );
  });
});
