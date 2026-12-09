/**
 * Builds the dated Codex price table from LiteLLM's model price catalog. All
 * rates are USD per 1M tokens.
 */

/** OpenAI processing tiers and their suffixes in LiteLLM rate keys. */
export const SERVICE_TIERS = {
  standard: '',
  fast: '_priority',
  flex: '_flex',
  ultrafast: '_ultrafast',
} as const;

export type ServiceTier = keyof typeof SERVICE_TIERS;

/** The rates of one model and tier. */
export interface PriceRates {
  input: number;
  cached_input: number;
  /** `null` when the model has no separate cache-write rate. */
  cache_write: number | null;
  output: number;
  /** Input-token threshold above which requests use the `long_*` rates; `null` when the model has one rate. */
  long_context_above_input_tokens: number | null;
  long_input: number | null;
  long_cached_input: number | null;
  long_cache_write: number | null;
  long_output: number | null;
}

/** Rates for one model and tier, valid from `valid_from` through the day before `valid_until`. */
export interface PriceRow extends PriceRates {
  model: string;
  service_tier: ServiceTier;
  /** ISO date of the first day the rates apply; `null` for the first rates of a model and tier. */
  valid_from: string | null;
  /** ISO date of the first day the rates no longer apply; `null` for current rates. */
  valid_until: string | null;
}

/** LiteLLM model price entry, keyed by rate name. */
export type LiteLLMEntry = Record<string, unknown>;

const SNAPSHOT_SUFFIX = /-\d{4}-\d{2}-\d{2}$/;
const NON_TEXT_MODEL = /image|realtime|audio|search|transcribe|tts|deep-research/;
/** Model ids that LiteLLM lists and OpenAI's pricing page does not. */
const UNLISTED_MODELS: ReadonlySet<string> = new Set(['gpt-5.6']);

/**
 * Returns whether a LiteLLM entry is a supported OpenAI text model: a `gpt-*`
 * or `o*` chat or responses model with a cached-input rate. Dated snapshots
 * are excluded because Codex reports model aliases.
 */
export function isCodexModel(name: string, entry: LiteLLMEntry): boolean {
  return (
    entry.litellm_provider === 'openai' &&
    (entry.mode === 'chat' || entry.mode === 'responses') &&
    typeof entry.cache_read_input_token_cost === 'number' &&
    /^(gpt-\d|o\d)/.test(name) &&
    !SNAPSHOT_SUFFIX.test(name) &&
    !NON_TEXT_MODEL.test(name) &&
    !UNLISTED_MODELS.has(name)
  );
}

/** Converts a per-token rate to USD per 1M tokens and rounds floating-point noise. */
function perMillion(value: unknown): number | null {
  return typeof value === 'number' ? Math.round(value * 1e12) / 1e6 : null;
}

/**
 * Returns the rates LiteLLM lists for `tier`, or `null` when the model is not
 * offered in that tier.
 */
export function ratesFromLiteLLM(entry: LiteLLMEntry, tier: ServiceTier): PriceRates | null {
  const suffix = SERVICE_TIERS[tier];
  const input = perMillion(entry[`input_cost_per_token${suffix}`]);
  const output = perMillion(entry[`output_cost_per_token${suffix}`]);
  if (input === null || output === null) {
    return null;
  }
  const cachedInput = perMillion(entry[`cache_read_input_token_cost${suffix}`]) ?? input;
  const longKey = Object.keys(entry).find((key) =>
    new RegExp(`^input_cost_per_token_above_\\d+k_tokens${suffix}$`).test(key),
  );
  const above = longKey === undefined ? null : /_above_(\d+)k_tokens/.exec(longKey)![1]!;
  const long = (name: string) =>
    above === null ? null : perMillion(entry[`${name}_above_${above}k_tokens${suffix}`]);
  return {
    input,
    cached_input: cachedInput,
    cache_write: perMillion(entry[`cache_creation_input_token_cost${suffix}`]),
    output,
    long_context_above_input_tokens: above === null ? null : Number(above) * 1000,
    long_input: long('input_cost_per_token'),
    long_cached_input: long('cache_read_input_token_cost'),
    long_cache_write: long('cache_creation_input_token_cost'),
    long_output: long('output_cost_per_token'),
  };
}

const RATE_FIELDS = [
  'input',
  'cached_input',
  'cache_write',
  'output',
  'long_context_above_input_tokens',
  'long_input',
  'long_cached_input',
  'long_cache_write',
  'long_output',
] as const satisfies readonly (keyof PriceRates)[];

function sameRates(a: PriceRates, b: PriceRates): boolean {
  return RATE_FIELDS.every((field) => a[field] === b[field]);
}

function pickRates(row: PriceRates): PriceRates {
  return {
    input: row.input,
    cached_input: row.cached_input,
    cache_write: row.cache_write,
    output: row.output,
    long_context_above_input_tokens: row.long_context_above_input_tokens,
    long_input: row.long_input,
    long_cached_input: row.long_cached_input,
    long_cache_write: row.long_cache_write,
    long_output: row.long_output,
  };
}

/** A model and tier with the rates fetched today. */
export interface CurrentPrice {
  model: string;
  service_tier: ServiceTier;
  rates: PriceRates;
}

/**
 * Adds today's rates to the price history. The first row for a model and tier
 * has no `valid_from`. When rates change, the current row ends on `today` and
 * a new row starts on `today`. Rows for models no longer listed are retained.
 */
export function mergePriceHistory(
  history: readonly PriceRow[],
  current: readonly CurrentPrice[],
  today: string,
): PriceRow[] {
  const rows = history.map((row) => ({ ...row }));
  for (const price of current) {
    const rowsOfPrice = rows.filter(
      (row) => row.model === price.model && row.service_tier === price.service_tier,
    );
    const open = rowsOfPrice.find((row) => row.valid_until === null);
    if (open !== undefined && sameRates(open, price.rates)) {
      continue;
    }
    if (open !== undefined) {
      open.valid_until = today;
    }
    rows.push({
      model: price.model,
      service_tier: price.service_tier,
      valid_from: rowsOfPrice.length === 0 ? null : today,
      valid_until: null,
      ...pickRates(price.rates),
    });
  }
  return rows.sort(
    (a, b) =>
      a.model.localeCompare(b.model) ||
      a.service_tier.localeCompare(b.service_tier) ||
      (a.valid_from ?? '').localeCompare(b.valid_from ?? ''),
  );
}

/** The models.dev rates of a model, per 1M tokens. */
export interface ModelsDevCost {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
}

/**
 * Lists standard-tier rates that differ between LiteLLM and models.dev,
 * as `<model> <field>: <LiteLLM> vs <models.dev>`.
 */
export function standardRateMismatches(
  current: readonly CurrentPrice[],
  modelsDev: ReadonlyMap<string, ModelsDevCost>,
): string[] {
  const mismatches: string[] = [];
  for (const price of current) {
    const cost = price.service_tier === 'standard' ? modelsDev.get(price.model) : undefined;
    if (cost === undefined) {
      continue;
    }
    const pairs: [string, number | null, number | undefined][] = [
      ['input', price.rates.input, cost.input],
      ['cached_input', price.rates.cached_input, cost.cache_read],
      ['cache_write', price.rates.cache_write, cost.cache_write],
      ['output', price.rates.output, cost.output],
    ];
    for (const [field, litellm, modelsDevRate] of pairs) {
      if (litellm !== null && modelsDevRate !== undefined && litellm !== modelsDevRate) {
        mismatches.push(`${price.model} ${field}: ${litellm} vs ${modelsDevRate}`);
      }
    }
  }
  return mismatches;
}
