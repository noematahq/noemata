import { Ajv2019 } from 'ajv/dist/2019.js';
import { describe, expect, it } from 'vitest';
import { createValidatorFromSchema, ts } from '@noemata/tinyschema';
import { resourcesFileDefinitionSchema } from '../../db/resources/resources_file_definition.ts';
import { viewDefinitionSchema } from '../view_definition.ts';
import { viewMeasureSchema } from './measure.ts';

const counterCases = [
  { counter: { value: 'Value', temporality: 'delta' }, valid: true },
  { counter: { value: 'Value', temporality: 'cumulative' }, valid: true },
  ...[true, false].flatMap((nullable) => [
    { counter: { value: 'Value', temporality: 'delta', nullable }, valid: true },
    ...[true, false].map((monotonic) => ({
      counter: { value: 'Value', temporality: 'cumulative', nullable, monotonic },
      valid: true,
    })),
  ]),
  ...[true, false].map((monotonic) => ({
    counter: { value: 'Value', temporality: 'delta', monotonic },
    valid: false,
  })),
  { counter: { value: 'Value', temporality: 'cumulative', nullable: 'false' }, valid: false },
  { counter: { value: 'Value', temporality: 'cumulative', monotonic: 'true' }, valid: false },
  { counter: { value: 'Value', nullable: false }, valid: false },
];

describe.each(['AJV', 'cfworker'] as const)('counter guarantees (%s)', (implementation) => {
  const schemas = {
    measure: viewMeasureSchema,
    view: viewDefinitionSchema,
    resources: resourcesFileDefinitionSchema,
  };
  const validators = Object.fromEntries(
    Object.entries(schemas).map(([name, schema]) => {
      const ajv = new Ajv2019({ strict: false, validateFormats: false, inlineRefs: false });
      const cfworker = createValidatorFromSchema(schema);
      const validate =
        implementation === 'AJV'
          ? ajv.compile(ts.standalone(schema, { draft: 'draft/2019-09' }))
          : (value: unknown) => cfworker.validate(value).valid;
      return [name, validate];
    }),
  );

  it('accepts nullability on counters and monotonicity only on cumulative counters', () => {
    expect(
      counterCases.map(({ counter }) => ({
        counter,
        valid: validators.measure!({ counter }),
      })),
    ).toEqual(counterCases);
  });

  it('enforces counter guarantees inside a timeseries with map', () => {
    expect(
      counterCases.map(({ counter }) => ({
        counter,
        valid: validators.view!({
          tables: {
            samples: {
              timeseries: {
                from: 'metrics',
                timestamp: 'TimeUnix',
                identity: ['Series'],
                with: { Total: { counter } },
              },
            },
          },
        }),
      })),
    ).toEqual(counterCases);
  });

  it('rejects guarantees on every other measure kind', () => {
    const measures = {
      rate: { of: 'Total' },
      sli: { good: 'Good', total: 'Total' },
      level: { value: 'Value', combine: 'sum' },
      distribution: { buckets: 'Buckets', bounds: 'Bounds', temporality: 'cumulative' },
      quantile: { of: 'Histogram', at: 0.95 },
      observations: { of: 'Histogram' },
      mean: { of: 'Histogram' },
      minimum: { of: 'Histogram' },
      maximum: { of: 'Histogram' },
    };
    expect(
      Object.fromEntries(
        Object.entries(measures).map(([kind, body]) => [
          kind,
          [
            validators.measure!({ [kind]: body }),
            validators.measure!({ [kind]: { ...body, nullable: false } }),
            validators.measure!({ [kind]: { ...body, monotonic: true } }),
          ],
        ]),
      ),
    ).toEqual(
      Object.fromEntries(Object.keys(measures).map((kind) => [kind, [true, false, false]])),
    );
  });

  it('rejects guarantees on rollups and their variants', () => {
    const rollup = {
      from: 'samples',
      dimensions: ['Series'],
      measures: ['Total'],
      variants: { minute: { grain: '1m' } },
    };
    expect(
      [
        rollup,
        { ...rollup, nullable: false },
        { ...rollup, monotonic: true },
        { ...rollup, variants: { minute: { grain: '1m', nullable: false } } },
        { ...rollup, variants: { minute: { grain: '1m', monotonic: true } } },
      ].map((rollup) =>
        validators.resources!({ resources: { totals: { enabled: false, rollup } } }),
      ),
    ).toEqual([true, false, false, false, false]);
  });

  it('accepts row counters and SLIs on event tables without permitting series measures', () => {
    const entries = [
      { counter: { value: '1', temporality: 'delta' } },
      { sli: { good: 'Good', total: 'Total' } },
      { counter: { value: 'Value', temporality: 'cumulative' } },
      { rate: { of: 'Total' } },
      { sli: { good: 'Good', total: 'Total', objective: 99.9 } },
      { sli: { good: 'Good', total: 'Total', window: '7d' } },
    ];
    expect(
      entries.map((entry) =>
        validators.view!({
          tables: { events: { table: { with: { Reading: entry } } } },
        }),
      ),
    ).toEqual([true, true, false, false, false, false]);
  });
});
