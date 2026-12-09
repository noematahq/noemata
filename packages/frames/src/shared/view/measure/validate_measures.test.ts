import { describe, expect, it } from 'vitest';
import type { ViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import type { ViewNode } from '../model/view_node.ts';
import { FrameViews } from '../../testing/frame_views.ts';
import { TEST_VIEW_DIALECT } from '../../testing/test_view_dialect.ts';
import { documentFromDefinition } from '../../testing/document_from_definition.ts';
import { isMeasureLowerable, validateViewMeasures } from './validate_measures.ts';

/**
 * The view of one table `metrics` with `scalars`: a `timeseries` keyed on
 * the service and metric, a `table` with a timestamp, or a `table` without
 * one. The schema lets a `table` entry declare only row measures, so the
 * plain shapes are declared by a `source` frame and the scalars are added by
 * the import, at `/view/imports/source/with`.
 */
async function view(
  scalars: Record<string, ViewMeasure | string>,
  shape: 'timeseries' | 'table' | 'untimed' = 'timeseries',
): Promise<ViewNode> {
  const from = 'otel_metrics_sum';
  const frame = (name: string, definition: ViewDefinition) =>
    documentFromDefinition(
      frameDocumentKind,
      { view: definition },
      { path: `@frames/${name}.frame.json` },
    );
  const source = frame('source', {
    tables: {
      metrics: { table: shape === 'table' ? { from, timestamp: 'TimeUnix' } : { from } },
    },
  });
  const root = frame(
    'root',
    shape === 'timeseries'
      ? {
          tables: {
            metrics: {
              timeseries: {
                from,
                timestamp: 'TimeUnix',
                identity: ['ServiceName', 'MetricName'],
                accumulation_start: 'StartTimeUnix',
                with: scalars,
              },
            },
          },
        }
      : { imports: { source: { tables: ['metrics'], with: scalars } }, tables: {} },
  );
  return new FrameViews(async (name) => {
    if (name !== 'source') {
      throw new Error(`unexpected frame lookup: ${name}`);
    }
    return source;
  }, TEST_VIEW_DIALECT).view(root);
}

/** Each issue as `[pointer, first sentence]`, so a diff reads as the message does. */
const issues = (compiled: ViewNode): string[][] =>
  validateViewMeasures(compiled).map((issue) => [issue.pointer, issue.message.split('. ')[0]]);

describe('validateViewMeasures', () => {
  it('requires both SLI components to be lowerable counters on the same table', async () => {
    const sli = { sli: { good: 'Good', total: 'Total' } };
    const delta: ViewMeasure = { counter: { value: '1', temporality: 'delta' } };
    const cases: Record<string, ViewMeasure | string>[] = [
      { Good: delta, Total: delta },
      { Good: delta },
      { Good: delta, Total: 'count()' },
      { Good: delta, Total: { rate: { of: 'Good' } } },
      { Good: delta, Total: { counter: { value: 'Value', temporality: 'cumulative' } } },
      { Good: delta, Total: { sli: { good: 'Good', total: 'Ratio' } } },
    ];
    expect(
      await Promise.all(
        cases.map(async (scalars) => {
          const compiled = await view({ ...scalars, Ratio: sli }, 'table');
          return {
            valid: validateViewMeasures(compiled).length === 0,
            lowerable: isMeasureLowerable(compiled.relations.get('metrics')!, 'Ratio', sli),
          };
        }),
      ),
    ).toEqual([
      { valid: true, lowerable: true },
      ...Array.from({ length: 5 }, () => ({ valid: false, lowerable: false })),
    ]);
  });
  it('passes a well-formed counter, rate and level', async () => {
    expect(
      validateViewMeasures(
        await view({
          Bytes: { counter: { value: 'Value', temporality: 'cumulative' } },
          Rate: { rate: { of: 'Bytes' } },
          Level: { level: { value: 'Value', combine: 'sum' } },
        }),
      ),
    ).toEqual([]);
  });

  it('passes a well-formed distribution and its readings', async () => {
    expect(
      validateViewMeasures(
        await view({
          Latency: {
            distribution: {
              buckets: 'BucketCounts',
              bounds: 'ExplicitBounds',
              sum: 'Sum',
              min: 'Min',
              temporality: 'cumulative',
            },
          },
          P95: { quantile: { of: 'Latency', at: 0.95 } },
          Count: { observations: { of: 'Latency' } },
          Mean: { mean: { of: 'Latency' } },
          Lowest: { minimum: { of: 'Latency' } },
        }),
      ),
    ).toEqual([]);
  });

  it('reports a reading pointed at a name the table does not define', async () => {
    expect(issues(await view({ P95: { quantile: { of: 'Latency', at: 0.95 } } }))).toEqual([
      [
        '/view/tables/metrics/timeseries/with/P95',
        'Reading "P95" reads "Latency", which table "metrics" does not define',
      ],
    ]);
  });

  it('reports a reading pointed at something that is not a distribution', async () => {
    expect(
      issues(
        await view({
          Bytes: { counter: { value: 'Value', temporality: 'cumulative' } },
          P95: { quantile: { of: 'Bytes', at: 0.95 } },
        }),
      ),
    ).toEqual([
      [
        '/view/tables/metrics/timeseries/with/P95',
        'Reading "P95" reads "Bytes", which is not a distribution measure',
      ],
    ]);
  });

  it('reports a reading needing a column its distribution does not declare', async () => {
    // `mean` divides the observation total, which the buckets cannot supply.
    expect(
      issues(
        await view({
          Latency: {
            distribution: {
              buckets: 'BucketCounts',
              bounds: 'ExplicitBounds',
              temporality: 'cumulative',
            },
          },
          Mean: { mean: { of: 'Latency' } },
          Highest: { maximum: { of: 'Latency' } },
        }),
      ),
    ).toEqual([
      [
        '/view/tables/metrics/timeseries/with/Mean',
        'Reading "Mean" needs the `sum` of distribution "Latency", which does not declare one — a mean reads that column, not the buckets',
      ],
      [
        '/view/tables/metrics/timeseries/with/Highest',
        'Reading "Highest" needs the `max` of distribution "Latency", which does not declare one — a maximum reads that column, not the buckets',
      ],
    ]);
  });

  it('reports a quantile cutting outside [0, 1]', async () => {
    expect(
      issues(
        await view({
          Latency: {
            distribution: {
              buckets: 'BucketCounts',
              bounds: 'ExplicitBounds',
              temporality: 'cumulative',
            },
          },
          P95: { quantile: { of: 'Latency', at: 95 } },
        }),
      ),
    ).toEqual([
      [
        '/view/tables/metrics/timeseries/with/P95',
        'Quantile "P95" cuts at 95, which is not a probability — `at` is in [0, 1], so p95 is `0.95`',
      ],
    ]);
  });

  it('reports a distribution helper colliding with an authored scalar', async () => {
    expect(
      issues(
        await view({
          Latency: {
            distribution: {
              buckets: 'BucketCounts',
              bounds: 'ExplicitBounds',
              temporality: 'cumulative',
            },
          },
          LatencyBounds: 'ExplicitBounds',
        }),
      ),
    ).toEqual([
      [
        '/view/tables/metrics/timeseries/with/Latency',
        'Measure "Latency" derives a scalar named "LatencyBounds", which table "metrics" already defines',
      ],
    ]);
  });

  it('reports a keyed measure on a table that declares no timeseries', async () => {
    expect(
      issues(
        await view({ Bytes: { counter: { value: 'Value', temporality: 'cumulative' } } }, 'table'),
      ),
    ).toEqual([
      [
        '/view/imports/source/with/Bytes',
        'Measure "Bytes" reads across a series\' samples, but table "metrics" is a `table`, not a `timeseries` — it declares no `identity`',
      ],
    ]);
  });

  it('reports a measure that orders samples on a table with no timestamp', async () => {
    expect(
      issues(await view({ Latest: { level: { value: 'Value', combine: 'sum' } } }, 'untimed')),
    ).toEqual([
      [
        '/view/imports/source/with/Latest',
        'Measure "Latest" reads across a series\' samples, but table "metrics" is a `table`, not a `timeseries` — it declares no `identity`',
      ],
      [
        '/view/imports/source/with/Latest',
        'Measure "Latest" orders a series\' samples, but table "metrics" declares no `timestamp`',
      ],
    ]);
  });

  it('passes a level whose folds distribute, even with nothing declared', async () => {
    // `max` x `max` needs no series key and no ordering — one aggregate over rows.
    expect(
      validateViewMeasures(
        await view(
          { Peak: { level: { value: 'Value', reduce: 'max', combine: 'max' } } },
          'untimed',
        ),
      ),
    ).toEqual([]);
  });

  it('reports a rate pointing at a name the table does not define', async () => {
    expect(issues(await view({ Rate: { rate: { of: 'Missing' } } }))[0][1]).toBe(
      'Rate "Rate" reads "Missing", which table "metrics" does not define',
    );
  });

  it('reports a rate pointing at something that is not a counter', async () => {
    expect(
      issues(
        await view({
          Mem: { level: { value: 'Value', combine: 'sum' } },
          Rate: { rate: { of: 'Mem' } },
        }),
      )[0][1],
    ).toBe('Rate "Rate" reads "Mem", which is not a counter measure');
  });

  it('reserves only the helper names the table will actually emit', async () => {
    // A delta counter lags nothing and a table with no `start` never partitions
    // by epoch, so claiming those names would reject a frame that lowers fine.
    expect(
      validateViewMeasures(
        await view({
          Tokens: { counter: { value: 'Value', temporality: 'delta' } },
          TokensPrev: "Attributes['prev']",
          _series_epoch: "Attributes['epoch']",
        }),
      ),
    ).toEqual([]);
  });

  it('reports a helper name the table already defines', async () => {
    expect(
      issues(
        await view({
          Bytes: { counter: { value: 'Value', temporality: 'cumulative' } },
          _series_key: "Attributes['k']",
        }),
      )[0][1],
    ).toBe(
      'Measure "Bytes" derives a scalar named "_series_key", which table "metrics" already defines',
    );
  });
});
