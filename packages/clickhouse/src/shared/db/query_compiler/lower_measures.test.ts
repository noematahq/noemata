import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testMeasure } from '@noemata/frames/shared/testing/test_measure.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { ScalarFixture, TableFixture } from '@noemata/frames/shared/testing/view_fixtures.ts';
import {
  ParameterizedViewRelationNode,
  ParameterizedViewNode,
} from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import type { ViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import { UNSCOPED, viewScope } from '@noemata/frames/shared/view/model/view_scope.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { makeResolver } from '@noemata/frames/shared/document/frame_document_resolver.ts';
import type { ViewRelationTimeseries } from '@noemata/frames/shared/view/model/view_relation_node.ts';
import { secondBuildConstructions } from '@noemata/frames/shared/testing/second_build_constructions.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { parameterizedRelationOf, viewTableOf } from '../../testing/clickhouse_view_fixtures.ts';
import { clickhouseViewDialect } from './lower_measures.ts';

/** The OTel metric sample shape the shipped packs declare, as a fixture. */
const OTEL_SAMPLES: ViewRelationTimeseries = {
  identity: [
    q.cached.syntax.expression('ServiceName'),
    q.cached.syntax.expression('ResourceAttributes'),
    q.cached.syntax.expression('MetricName'),
    q.cached.syntax.expression('Attributes'),
  ],
  accumulationStart: q.cached.syntax.expression('StartTimeUnix'),
};

const IDENTITY = 'ServiceName, ResourceAttributes, MetricName, Attributes';
const SERIES_KEY = `cityHash64(${IDENTITY})`;
const SERIES_EPOCH = `cityHash64(${IDENTITY}, StartTimeUnix)`;
const EPOCH_PREV_TIME =
  'lagInFrame(toNullable(TimeUnix)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix)';
/** `toFloat64` keeps an integer column legal in `greatest`; the outer `ifNull` keeps a nullable one non-null. */
const step = (prev: string, value = 'Value'): string =>
  `ifNull(greatest(0., toFloat64(${value}) - ifNull(${prev}, toFloat64(${value}))), 0.)`;

/** The `metrics` table binding over the OTel sum table, with `table` overriding its fields. */
function binding(
  scalars: Record<string, ViewMeasure | string>,
  table: Partial<TableFixture> = {},
): TableFixture {
  const bindings = new Map<string, ScalarFixture>(
    Object.entries(scalars).map(([name, entry]) => [
      name,
      typeof entry === 'string'
        ? { title: name, expression: entry }
        : { title: name, measure: testMeasure(entry) },
    ]),
  );
  return {
    table: 'otel_metrics_sum',
    timestamp: q.cached.syntax.expression('TimeUnix'),
    timeseries: OTEL_SAMPLES,
    scalars: bindings,
    ...table,
  };
}

/**
 * A view whose `metrics` table reads its own declared scalars, as
 * `ViewNode.parameterize` builds one, so the view table keeps the lowered set.
 */
function view(
  scalars: Record<string, ViewMeasure | string>,
  table: Partial<TableFixture> = {},
): ParameterizedViewNode {
  const viewRelation = viewTableOf('metrics', binding(scalars, table));
  return new ParameterizedViewNode(
    new Map([['metrics', ParameterizedViewRelationNode.over('metrics', viewRelation, UNSCOPED)]]),
    new Map(),
    new Map(),
    UNSCOPED,
    null,
  );
}

/** The lowered table's scalars as `name -> expression SQL`, in emission order. */
function lower(
  scalars: Record<string, ViewMeasure | string>,
  table?: Partial<TableFixture>,
): Record<string, string> {
  const lowered = parameterizedRelationOf('metrics', binding(scalars, table)).lower();
  return Object.fromEntries(
    [...lowered.scalars].map(([name, scalar]) => [name, renderExpression(scalar.expression)]),
  );
}

/**
 * A scalar's expression as ClickHouse SQL text: authored/interpolated text as
 * written, a pre-built {@link QueryExpressionNode} rendered by the dialect.
 * The tests read a canonical dialect-rendered form so the internal
 * text-vs-node split of the emitting helper is invisible to the assertions.
 */
function renderExpression(expression: string | QueryExpressionNode): string {
  return typeof expression === 'string' ? expression : clickhouseDialect.render(expression).sql;
}

const NET_RX_WHERE = "IsMonotonic AND MetricName = 'system.network.io' AND Direction = 'receive'";
const NET_RX: ViewMeasure = {
  counter: { value: 'Value', where: NET_RX_WHERE, temporality: 'cumulative' },
};

describe('ParameterizedViewNode.lower', () => {
  it('lowers a binding once for every view that shares it', () => {
    const first = view({ NetRxBytes: NET_RX });
    const second = new ParameterizedViewNode(
      first.relations,
      first.ancestors,
      first.bindings,
      viewScope(testInterning.cached, { ...UNSCOPED, where: [] }),
      null,
    );
    expect(
      first.lower().relations.get('metrics')!.scalars ===
        second.lower().relations.get('metrics')!.scalars,
    ).toBe(true);
  });

  describe('cumulative counter', () => {
    it('lowers to shared series scalars, one value lag, and one plain aggregate', () => {
      expect(lower({ NetRxBytes: NET_RX })).toEqual({
        _series_key: SERIES_KEY,
        _series_epoch: SERIES_EPOCH,
        _epoch_prev_time: EPOCH_PREV_TIME,
        NetRxBytesPrev:
          'lagInFrame(toNullable(Value)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix)',
        NetRxBytes:
          `sumIf(${step('NetRxBytesPrev')}, ${NET_RX_WHERE})` +
          ` + sumIf(Value, ${NET_RX_WHERE} AND (isNull(_epoch_prev_time)` +
          ' AND StartTimeUnix >= fromUnixTimestamp64Milli(_time_start)))',
      });
    });

    it('keeps the predicate out of the series key, so every measure partitions alike', () => {
      // Masking the `where` into the key gave each measure its own PARTITION BY:
      // measured at 6 sorts / 3 windows against 2 sorts / 1 window for three
      // measures, and 8.6x at six.
      const lowered = lower({
        NetRxBytes: NET_RX,
        DiskOps: {
          counter: {
            value: 'Value',
            where: "MetricName = 'system.disk.operations'",
            temporality: 'cumulative',
          },
        },
      });
      expect(lowered._series_epoch).toBe(SERIES_EPOCH);
      expect(Object.keys(lowered).filter((n) => n.startsWith('_series'))).toEqual([
        '_series_key',
        '_series_epoch',
      ]);
    });

    it('reads as 0 rather than NULL when it selects no rows', () => {
      // `sum` over a nullable argument returns NULL for an empty group, which
      // would annihilate any expression adding this reading to another.
      const bytes = lower({
        Bytes: { counter: { value: 'Value', temporality: 'cumulative' } },
      }).Bytes;
      expect(bytes).not.toContain('isNotNull');
      expect(bytes).toContain('ifNull(BytesPrev, toFloat64(Value))');
    });

    it('partitions on the epoch so a reset opens a new accumulation', () => {
      // Without the epoch in the key the lag spans the reset, `greatest(0., …)`
      // clamps the negative step to zero, and everything accumulated since the
      // reset is lost. Measured: 239 series reset in 24h of live data.
      expect(lower({ Bytes: { counter: { value: 'Value', temporality: 'cumulative' } } })).toEqual({
        _series_key: SERIES_KEY,
        _series_epoch: SERIES_EPOCH,
        _epoch_prev_time: EPOCH_PREV_TIME,
        BytesPrev:
          'lagInFrame(toNullable(Value)) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix)',
        Bytes:
          `sum(${step('BytesPrev')})` +
          ' + sumIf(Value, isNull(_epoch_prev_time)' +
          ' AND StartTimeUnix >= fromUnixTimestamp64Milli(_time_start))',
      });
    });

    it('falls back to the plain series key when the table declares no start', () => {
      const lowered = lower(
        { Bytes: { counter: { value: 'Value', temporality: 'cumulative' } } },
        {
          timeseries: {
            identity: [q.cached.syntax.expression('Host'), q.cached.syntax.expression('Metric')],
          },
        },
      );
      expect(lowered).toEqual({
        _series_key: 'cityHash64(Host, Metric)',
        _series_prev_time:
          'lagInFrame(toNullable(TimeUnix)) OVER (PARTITION BY _series_key ORDER BY TimeUnix)',
        BytesPrev:
          'lagInFrame(toNullable(Value)) OVER (PARTITION BY _series_key ORDER BY TimeUnix)',
        Bytes: `sum(${step('BytesPrev')})`,
      });
    });

    it('reads a value expression, not only a column', () => {
      expect(
        lower({
          Observations: {
            counter: { value: 'toFloat64(Count)', where: 'IsMonotonic', temporality: 'cumulative' },
          },
        }).ObservationsPrev,
      ).toBe(
        'lagInFrame(toNullable(toFloat64(Count))) OVER (PARTITION BY _series_epoch ORDER BY TimeUnix)',
      );
    });
  });

  describe('delta counter', () => {
    it('is one sumIf — no key, no window, nothing to read off the table', () => {
      expect(
        lower({
          Tokens: {
            counter: {
              value: 'Value',
              where: "MetricName = 'claude_code.token.usage'",
              temporality: 'delta',
            },
          },
        }),
      ).toEqual({ Tokens: "sumIf(Value, MetricName = 'claude_code.token.usage')" });
    });

    it('drops the predicate entirely when there is nothing to select', () => {
      expect(lower({ All: { counter: { value: 'Value', temporality: 'delta' } } })).toEqual({
        All: 'sum(Value)',
      });
    });
  });

  describe('level', () => {
    it('reads the newest sample per series and sums across them', () => {
      expect(
        lower({
          MemUsed: {
            level: { value: 'Value', where: "MetricName = 'system.memory.usage'", combine: 'sum' },
          },
        }),
      ).toEqual({
        _series_key: SERIES_KEY,
        MemUsed:
          'arraySum(arrayMap(x -> x.2, mapValues(maxMapIf(map(_series_key, (TimeUnix, Value)),' +
          " MetricName = 'system.memory.usage'))))",
      });
    });

    it('keys on the series, never the epoch, so a reset is not a second series', () => {
      // A level is what the thing *was*; splitting at a reset would count each
      // epoch's last reading as its own series and sum them.
      expect(lower({ MemUsed: { level: { value: 'Value', combine: 'sum' } } })._series_epoch).toBe(
        undefined,
      );
    });

    it('drops the key when reduce and combine are the same fold', () => {
      expect(
        lower({
          PeakRss: {
            level: {
              value: 'Value',
              where: "MetricName = 'process.memory.usage'",
              reduce: 'max',
              combine: 'max',
            },
          },
        }),
      ).toEqual({ PeakRss: "maxIf(Value, MetricName = 'process.memory.usage')" });
    });

    it('keeps the key for avg × avg, which does not distribute', () => {
      // A plain avg over the rows weights each series by how often it reports.
      expect(
        lower({
          Utilization: {
            level: {
              value: 'Value',
              where: "MetricName = 'nodejs.eventloop.utilization'",
              reduce: 'avg',
              combine: 'avg',
            },
          },
        }),
      ).toEqual({
        _series_key: SERIES_KEY,
        Utilization:
          'arrayAvg(mapValues(avgMapIf(map(_series_key, Value),' +
          " MetricName = 'nodejs.eventloop.utilization')))",
      });
    });

    it('keeps the key when the folds differ', () => {
      expect(
        lower({
          RssBytes: {
            level: {
              value: 'Value',
              where: "MetricName = 'process.memory.usage'",
              reduce: 'max',
              combine: 'sum',
            },
          },
        }).RssBytes,
      ).toBe(
        "arraySum(mapValues(maxMapIf(map(_series_key, Value), MetricName = 'process.memory.usage')))",
      );
    });

    it('averages across series with the array combine', () => {
      expect(lower({ Mean: { level: { value: 'Value', combine: 'avg' } } }).Mean).toBe(
        'arrayAvg(arrayMap(x -> x.2, mapValues(maxMap(map(_series_key, (TimeUnix, Value))))))',
      );
    });
  });

  describe('rate', () => {
    const STEP = step('NetRxBytesPrev');
    const SECONDS =
      '(toUnixTimestamp64Nano(toDateTime64(TimeUnix, 9))' +
      ' - toUnixTimestamp64Nano(toDateTime64(ifNull(_epoch_prev_time, TimeUnix), 9))) / 1e9';

    it('divides each series’ own rise by its own elapsed time, then sums', () => {
      // The rise a bucket counts includes the step *into* it, so it spans one
      // more sample interval than the samples inside the bucket do — dividing by
      // a group-wide span reports n/(n-1), and buries a short-lived series'
      // rate under the group's whole extent.
      expect(
        lower({ NetRxBytes: NET_RX, NetRxRate: { rate: { of: 'NetRxBytes' } } }),
      ).toMatchObject({
        NetRxRate:
          'arraySum(arrayMap((rise, seconds) -> if(seconds > 0, rise / seconds, 0.), ' +
          `mapValues(sumMapIf(map(_series_key, ${STEP}), ${NET_RX_WHERE})), ` +
          `mapValues(sumMapIf(map(_series_key, ${SECONDS}), ${NET_RX_WHERE}))))`,
      });
    });

    it('accumulates a reset series’ epochs together rather than as two rates', () => {
      // The window partitions by epoch so the lag never spans a reset, but the
      // maps key on the series: one series running at one rate.
      const lowered = lower({ NetRxBytes: NET_RX, NetRxRate: { rate: { of: 'NetRxBytes' } } });
      expect(lowered.NetRxRate).toContain('map(_series_key,');
      expect(lowered.NetRxRate).not.toContain('map(_series_epoch,');
      expect(lowered.NetRxBytesPrev).toContain('PARTITION BY _series_epoch');
    });

    it('normalises the timestamp so a DateTime column works, not just DateTime64', () => {
      expect(
        lower({ NetRxBytes: NET_RX, NetRxRate: { rate: { of: 'NetRxBytes' } } }).NetRxRate,
      ).toContain('toDateTime64(TimeUnix, 9)');
    });

    it('reads a delta counter’s samples as the rise, on the plain series partition', () => {
      // A delta point advances its start every sample, so keying the window on
      // the epoch would put every row in its own partition.
      const lowered = lower({
        Tokens: { counter: { value: 'Value', where: "MetricName = 'x'", temporality: 'delta' } },
        TokenRate: { rate: { of: 'Tokens' } },
      });
      expect(lowered.Tokens).toBe("sumIf(Value, MetricName = 'x')");
      expect(lowered.TokenRate).toContain(
        'sumMapIf(map(_series_key, if(isNull(_series_prev_time), 0., ifNull(toFloat64(Value), 0.))),' +
          " MetricName = 'x')",
      );
      expect(lowered._series_prev_time).toBe(
        'lagInFrame(toNullable(TimeUnix)) OVER (PARTITION BY _series_key ORDER BY TimeUnix)',
      );
      expect(lowered._series_epoch).toBe(undefined);
    });

    it('resolves a counter declared after it, and dedupes the window two rates share', () => {
      const lowered = lower({
        RateA: { rate: { of: 'Bytes' } },
        RateB: { rate: { of: 'Bytes' } },
        Bytes: { counter: { value: 'Value', temporality: 'delta' } },
      });
      expect(Object.keys(lowered)).toEqual([
        '_series_key',
        '_series_prev_time',
        'RateA',
        'RateB',
        'Bytes',
      ]);
      expect(lowered.RateA).toBe(lowered.RateB);
    });

    it('carries a window-free body over epochs for a cumulative counter on a table with a start', () => {
      const wholePartitions = (
        counter: ViewMeasure,
        table?: Partial<TableFixture>,
      ): { expression: string; partition: string } | undefined => {
        const lowered = view(
          { Counter: counter, CounterRate: { rate: { of: 'Counter' } } },
          table,
        ).lower();
        const body = lowered.relations.get('metrics')!.scalars.get('CounterRate')!.wholePartitions;
        return body === undefined
          ? undefined
          : { expression: renderExpression(body.expression), partition: body.partition };
      };
      const where = `${NET_RX_WHERE} AND isNotNull(Value)`;
      const seconds =
        '(toUnixTimestamp64Nano(toDateTime64(__l.1, 9)) - toUnixTimestamp64Nano(toDateTime64(__f.1, 9))) / 1e9';
      expect(wholePartitions(NET_RX)).toEqual({
        expression:
          "arrayMap((__last, __first) -> arrayMap(__per -> arraySum(arrayMap((rise, seconds) -> if(seconds > 0, rise / seconds, 0.), __per.2, __per.3)), [arrayReduce('sumMap', [arrayMap(__l -> __l.3, __last)], [arrayMap((__l, __f) -> greatest(0., __l.2 - __f.2), __last, __first)], " +
          `[arrayMap((__l, __f) -> ${seconds}, __last, __first)])])[1], ` +
          `array(mapValues(maxMapIf(map(_series_epoch, (TimeUnix, toFloat64(Value), _series_key)), ${where}))), ` +
          `array(mapValues(minMapIf(map(_series_epoch, (TimeUnix, toFloat64(Value))), ${where}))))[1]`,
        partition: '_series_epoch',
      });
      // Without an epoch the counter's resets sit inside one partition, where
      // only the per-step form clamps them; a delta counter has no epoch.
      expect(
        wholePartitions(NET_RX, {
          timeseries: { identity: OTEL_SAMPLES.identity },
        }),
      ).toBeUndefined();
      expect(
        wholePartitions({ counter: { value: 'Value', temporality: 'delta' } }),
      ).toBeUndefined();
    });

    it('declares that the series hashes determine the descriptive expressions without hashing them', () => {
      const lowered = view(
        { NetRxBytes: NET_RX, NetRxRate: { rate: { of: 'NetRxBytes' } } },
        {
          timeseries: { ...OTEL_SAMPLES, descriptive: [q.cached.syntax.expression('ProcessName')] },
        },
      ).lower();
      const scalars = lowered.relations.get('metrics')!.scalars;
      const determined = (name: string) =>
        scalars.get(name)!.determines?.map((node) => renderExpression(node));
      expect({
        key: renderExpression(scalars.get('_series_key')!.expression),
        keyDetermines: determined('_series_key'),
        epochDetermines: determined('_series_epoch'),
      }).toEqual({
        key: SERIES_KEY,
        keyDetermines: [...OTEL_SAMPLES.identity.map(renderExpression), 'ProcessName'],
        epochDetermines: [
          ...OTEL_SAMPLES.identity.map(renderExpression),
          'StartTimeUnix',
          'ProcessName',
        ],
      });
    });

    it('drops a rate whose target the table does not define', () => {
      expect(lower({ Rate: { rate: { of: 'Missing' } } })).toEqual({});
    });

    it('drops a rate whose target is not a counter', () => {
      expect(
        Object.keys(
          lower({
            Mem: { level: { value: 'Value', combine: 'sum' } },
            Rate: { rate: { of: 'Mem' } },
          }),
        ),
      ).not.toContain('Rate');
    });
  });

  describe('what the table must declare', () => {
    it('drops a keyed measure on a table with no timeseries shape', () => {
      expect(
        lower(
          { Bytes: { counter: { value: 'Value', temporality: 'cumulative' } } },
          { timeseries: undefined },
        ),
      ).toEqual({});
    });

    it('lowers a delta counter on a table that declares neither', () => {
      expect(
        lower(
          { Tokens: { counter: { value: 'Value', temporality: 'delta' } } },
          { timestamp: undefined, timeseries: undefined },
        ),
      ).toEqual({ Tokens: 'sum(Value)' });
    });
  });

  describe('the rest of the view', () => {
    it('leaves plain scalars alone and keeps the view identical when nothing is a measure', () => {
      const plain = view({ Device: "Attributes['device']" });
      expect(plain.lower().relations.get('metrics')!.scalars).toBe(
        plain.relations.get('metrics')!.scalars,
      );
    });

    it('carries the binding’s presentation onto the reading, and names the helpers', () => {
      const bound = view(
        {},
        {
          scalars: new Map([
            ['NetRxBytes', { title: 'Received', format: 'bytes', measure: testMeasure(NET_RX) }],
          ]),
        },
      );
      const lowered = bound.lower();
      expect(
        [...lowered.relations.get('metrics')!.scalars].map(([name, b]) => [
          name,
          b.title,
          b.format,
        ]),
      ).toEqual([
        ['_series_key', 'Series', undefined],
        ['_series_epoch', 'Series epoch', undefined],
        ['_epoch_prev_time', 'Previous sample time', undefined],
        ['NetRxBytesPrev', 'NetRxBytes · previous sample', undefined],
        ['NetRxBytes', 'Received', 'bytes'],
      ]);
    });

    it('drops a measure whose helper name the table already defines', () => {
      expect(
        lower({
          Bytes: { counter: { value: 'Value', temporality: 'cumulative' } },
          BytesPrev: "Attributes['key']",
        }),
      ).toEqual({ BytesPrev: "Attributes['key']" });
    });
  });
});

it('shares lowered definitions across scoped consumers and keeps their predicates independent', () => {
  const total: ViewMeasure = { counter: { value: 'Value', temporality: 'delta' } };
  const source = view({ Total: total });
  const definition = source.relations.get('metrics')!;
  const first = source.lower().relations.get('metrics')!;
  const where = clickhouseDialect.parseExpressionOrThrow(q.uncached, "ServiceName = 'frontend'");
  // The same view table under a consumer's own predicate.
  const scoped = source.withRelations(
    new Map([
      [
        'metrics',
        new ParameterizedViewRelationNode(
          'metrics',
          definition.viewRelation,
          definition.scope,
          definition.scalars,
          where,
          [],
          {},
        ),
      ],
    ]),
  );
  const second = scoped.lower().relations.get('metrics')!;
  expect({
    shared: first.scalars === second.scalars,
    scoped: second.where === where,
    unscoped: first.where,
  }).toEqual({ shared: true, scoped: true, unscoped: undefined });
  const changed = view({ Total: total }, { timestamp: q.cached.syntax.expression('OtherTime') });
  expect(changed.lower().relations.get('metrics')!.scalars).not.toBe(first.scalars);
  const edited = view({ Total: { counter: { value: 'OtherValue', temporality: 'delta' } } });
  expect(edited.lower().relations.get('metrics')!.scalars).not.toBe(first.scalars);
});

describe('lowered nodes', () => {
  it('embeds the authored timestamp node in a window scalar', () => {
    const timestamp = q.cached.syntax.expression('TimeUnix');
    const lowered = view({ NetRxBytes: NET_RX }, { timestamp }).lower();
    const prevTime = lowered.relations.get('metrics')!.scalars.get('_epoch_prev_time')!.expression;
    const occurrences: unknown[] = [];
    const walk = (value: unknown) => {
      if (value === timestamp) {
        occurrences.push(value);
      }
      if (value !== null && typeof value === 'object') {
        Object.values(value).forEach(walk);
      }
    };
    walk(prevTime);
    // The lag expression uses the timestamp in its argument and sort order.
    expect(occurrences).toHaveLength(2);
  });
});

describe('lowering along a chain', () => {
  async function chain(derived: Record<string, unknown>) {
    const document = documentFromDefinition(
      frameDocumentKind,
      {
        view: {
          tables: {
            samples: {
              timeseries: {
                from: 'otel_metrics_sum',
                timestamp: 'TimeUnix',
                identity: ['Attributes'],
                with: { Bytes: { counter: { value: 'Value', temporality: 'cumulative' } } },
              },
            },
            derived: { table: { from: 'samples', ...derived } },
          },
        },
      },
      { path: '@frames/chain.frame.json' },
    );
    const view = await new FrameViews(async (name) => {
      throw new Error(`unexpected frame lookup: ${name}`);
    }, clickhouseViewDialect).view(document);
    const lowered = view.parameterize(UNSCOPED).lower();
    return {
      samples: lowered.relations.get('samples')!,
      derived: lowered.relations.get('derived')!,
    };
  }

  it('extends the base table’s lowered set with the measures the derived table adds', async () => {
    const { samples, derived } = await chain({ with: { Rate: { rate: { of: 'Bytes' } } } });
    expect({
      sharedReading: derived.scalars.get('Bytes') === samples.scalars.get('Bytes'),
      sharedHelper: derived.scalars.get('_series_key') === samples.scalars.get('_series_key'),
      baseNames: [...samples.scalars.keys()],
      derivedNames: [...derived.scalars.keys()],
    }).toEqual({
      sharedReading: true,
      sharedHelper: true,
      baseNames: ['_series_key', '_series_prev_time', 'BytesPrev', 'Bytes'],
      derivedNames: ['_series_key', '_series_prev_time', 'BytesPrev', 'Bytes', 'Rate'],
    });
  });

  it('shares the base table’s lowered set when the derived table adds no scalar', async () => {
    const { samples, derived } = await chain({ where: "Attributes['k'] = 'v'" });
    expect(derived.scalars).toBe(samples.scalars);
  });

  it('lowers every measure again when the derived table restates the timestamp', async () => {
    const { samples, derived } = await chain({ timestamp: 'StartTimeUnix' });
    expect({
      sharedReading: derived.scalars.get('Bytes') === samples.scalars.get('Bytes'),
    }).toEqual({ sharedReading: false });
  });
});

it('shares the imported table’s lowered set when the import adds nothing', async () => {
  const samples = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          samples: {
            timeseries: {
              from: 'otel_metrics_sum',
              timestamp: 'TimeUnix',
              identity: ['Attributes'],
              with: { Bytes: { counter: { value: 'Value', temporality: 'cumulative' } } },
            },
          },
        },
      },
    },
    { path: '@frames/samples.frame.json' },
  );
  const views = new FrameViews(
    makeResolver(new Map([['samples', samples]])),
    clickhouseViewDialect,
  );
  const importer = documentFromDefinition(
    frameDocumentKind,
    { view: { imports: { samples: { tables: ['samples'] } }, tables: {} } },
    { path: '@frames/importer.frame.json' },
  );
  const [declared, imported] = await Promise.all([
    views.frame('samples').then((view) => view.parameterize(UNSCOPED).lower()),
    views.view(importer).then((view) => view.parameterize(UNSCOPED).lower()),
  ]);
  const base = declared.relations.get('samples')!;
  const own = imported.relations.get('samples')!;
  expect({
    base: own.viewRelation.base === base.viewRelation,
    scalars: own.scalars === base.scalars,
  }).toEqual({ base: true, scalars: true });
});

it('lowers the measures of a binding into a new view table from cached nodes', () => {
  // Each build lowers the binding from the same authored document nodes.
  const fixture = binding({ rx: NET_RX });
  expect(
    secondBuildConstructions(() => parameterizedRelationOf('metrics', fixture).lower()),
  ).toEqual([
    // Nodes built over uncached authored expression nodes remain uncached.
    'view_scalar uncached constructions=6 distinct=6',
    'function_call bypass constructions=5 distinct=5',
    'aggregate_call bypass constructions=3 distinct=3',
    'binary bypass constructions=3 distinct=3',
    'parameterized_view_relation uncached constructions=2 distinct=2',
    'over bypass constructions=1 distinct=1',
    'view_relation uncached constructions=1 distinct=1',
  ]);
});
