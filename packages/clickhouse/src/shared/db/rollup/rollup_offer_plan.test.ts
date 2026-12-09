import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { relationResources } from '@noemata/frames/shared/db/resources/relation_resources.ts';
import type { ResourceNode } from '@noemata/frames/shared/db/resources/resource_node.ts';
import {
  rollupOffer,
  rollupOffers,
  type RollupOffer,
  type RollupOfferMeasure,
} from '@noemata/frames/shared/db/resources/rollup_offer.ts';
import { tableSpecs } from '@noemata/frames/shared/db/table_specs.ts';
import {
  createFrameFixture,
  type FrameFixtureFile,
} from '@noemata/frames/shared/testing/frame_fixture.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { ViewMeasureScalarNode } from '@noemata/frames/shared/view/model/view_scalar_node.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  type NodeAccounting,
} from '@noemata/sql/node_accounting.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../testing/clickhouse_test_view_dialect.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import { projectionItem } from '../clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../query_compiler/lower_measures.ts';
import { clickhouseRollupOffer } from './rollup_offer_plan.ts';
import { clickhouseRollupShapes } from './rollup_plan.ts';
import { declaredTableKeys } from './table_definition_keys.ts';

const DEPLOYMENT = 'noemata_test';

const SPANS: FrameDefinition = {
  view: {
    tables: {
      spans: {
        table: {
          from: 'otel_traces',
          timestamp: 'Timestamp',
          where: "SpanKind = 'Server'",
          with: {
            ServiceName: "ResourceAttributes['service.name']",
            Route: "SpanAttributes['http.route']",
            Requests: 'count()',
            Errors: "countIf(StatusCode = 'Error')",
            ErrorRate: 'Errors / Requests',
            SuccessRate: '(Requests - Errors) / Requests',
            ExactLatency: 'quantileExact(0.95)(Duration)',
            ErrorTime: {
              counter: { value: 'Duration', where: "StatusCode = 'Error'", temporality: 'delta' },
            },
          },
        },
      },
    },
  },
};

const METRICS: FrameDefinition = {
  view: {
    tables: {
      sums: {
        timeseries: {
          from: 'otel_metrics_sum',
          timestamp: 'TimeUnix',
          identity: ['ServiceName', 'MetricName', 'Attributes'],
          with: {
            Host: "ResourceAttributes['host.name']",
            Bytes: {
              counter: {
                value: 'Value',
                where: "MetricName = 'bytes'",
                temporality: 'cumulative',
                nullable: false,
                monotonic: true,
              },
            },
            BytesRate: { rate: { of: 'Bytes' } },
          },
        },
      },
    },
  },
};

const SPAN_ROLLUPS: ResourcesFileDefinition = {
  resources: {
    red: {
      enabled: false,
      rollup: {
        from: 'spans',
        dimensions: ['ServiceName', 'StatusCode', { as: { Slow: 'Duration > 1000000000' } }],
        measures: [
          'ErrorRate',
          'Requests',
          { as: { SlowCount: 'countIf(Duration > 1000000000)' } },
        ],
        where: "ServiceName != '' AND Route != ''",
        variants: {
          '1m': { grain: '1m', retention: '7d' },
          '5m': { grain: '5m', retention: '30d' },
          '15m': { grain: '15m', retention: '90d' },
          '1h': { grain: '1h', retention: '400d' },
        },
      },
    },
    computed: {
      enabled: false,
      rollup: {
        from: 'spans',
        dimensions: ['ServiceName', { as: { IsError: "StatusCode = 'Error'" } }],
        measures: ['Requests', 'ErrorTime'],
        variants: { '1m': { grain: '1m' } },
      },
    },
    exact: {
      enabled: true,
      rollup: {
        from: 'spans',
        dimensions: ['ServiceName'],
        measures: ['Requests', 'ExactLatency'],
        variants: { '1m': { grain: '1m' } },
      },
    },
  },
};

const METRIC_ROLLUPS: ResourcesFileDefinition = {
  resources: {
    series: {
      enabled: true,
      rollup: {
        from: 'sums',
        dimensions: ['ServiceName', 'MetricName', 'Attributes', 'Host'],
        measures: ['BytesRate'],
        variants: { '1m': { grain: '1m' } },
      },
    },
  },
};

const HOSTS: FrameDefinition = {
  view: {
    tables: {
      hosts: {
        timeseries: {
          from: 'otel_metrics_gauge',
          timestamp: 'TimeUnix',
          identity: ['HostName', 'MetricName', 'Attributes'],
          with: {
            Used: { level: { value: 'Value', where: "MetricName = 'used'", combine: 'sum' } },
            Total: { level: { value: 'Value', where: "MetricName = 'total'", combine: 'sum' } },
            UsedShare: 'Used / nullif(Total, 0)',
            Device: "Attributes['device']",
            Mode: "Attributes['mode']",
            ReadOnly: "Mode = 'ro'",
            Sampled: 'rand() % 2 = 0',
            AttributeKey: 'arrayJoin(mapKeys(Attributes))',
            SampledDevice: "if(Sampled, Device, '')",
            Doubled: 'Value * 2',
            KindLabel: 'upper(Kind)',
          },
        },
      },
    },
  },
};

const HOST_ROLLUPS: ResourcesFileDefinition = {
  resources: {
    levels: {
      enabled: false,
      rollup: {
        from: 'hosts',
        dimensions: [
          'HostName',
          'MetricName',
          'Attributes',
          { as: { Kind: "Attributes['kind']" } },
        ],
        measures: ['Used', 'Total'],
        variants: { '1m': { grain: '1m' } },
      },
    },
  },
};

/** A table that names a condition and defines a measure over the name and one over its definition. */
const ERRORS: FrameDefinition = {
  view: {
    tables: {
      errors: {
        table: {
          from: 'otel_traces',
          timestamp: 'Timestamp',
          with: {
            ServiceName: "ResourceAttributes['service.name']",
            IsError: "StatusCode = 'Error'",
            ErrorTime: {
              counter: { value: 'Duration', where: "StatusCode = 'Error'", temporality: 'delta' },
            },
            NamedErrorTime: {
              counter: { value: 'Duration', where: 'IsError', temporality: 'delta' },
            },
            Requests: 'count()',
            // Aggregate scalars that the rollup does not list.
            ErrorCount: "countIf(StatusCode = 'Error')",
            ApiRequests: "countIf(ServiceName = 'api')",
            SlowRequests: 'countIf(Duration > 100)',
            TotalDuration: 'sum(Duration)',
          },
        },
      },
    },
  },
};

const ERROR_ROLLUPS: ResourcesFileDefinition = {
  resources: {
    errors: {
      enabled: false,
      rollup: {
        from: 'errors',
        dimensions: ['ServiceName'],
        measures: ['ErrorTime', 'Requests'],
        variants: { '1m': { grain: '1m' } },
      },
    },
  },
};

const FILES = {
  '@frames/views/errors.frame.json': ERRORS,
  '@frames/views/errors/acceleration.resources.json': ERROR_ROLLUPS,
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/spans/acceleration.resources.json': SPAN_ROLLUPS,
  '@frames/views/metrics.frame.json': METRICS,
  '@frames/views/metrics/acceleration.resources.json': METRIC_ROLLUPS,
  '@frames/views/hosts.frame.json': HOSTS,
  '@frames/views/hosts/acceleration.resources.json': HOST_ROLLUPS,
};

/** `FILES` with every declaration enabled, which installation reads. */
const ENABLED = {
  ...FILES,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      ...SPAN_ROLLUPS.resources,
      red: { ...SPAN_ROLLUPS.resources.red!, enabled: true },
      computed: { ...SPAN_ROLLUPS.resources.computed!, enabled: true },
    },
  },
};

/** A store over `files` that plans resources for the ClickHouse dialect. */
async function fixtureStore(files: Record<string, FrameFixtureFile> = FILES): Promise<FrameStore> {
  const fixture = await createFrameFixture(files);
  return fixture.store({
    dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
    resources: {
      deployment: DEPLOYMENT,
      dialect: clickhouseViewDialect,
      supports: () => ({ ok: true }),
      projectionItem,
      columnType: clickhouseColumnType,
      columnCodec: clickhouseColumnCodec,
      indexType: clickhouseIndexType,
    },
  });
}

/** The resource nodes of the table `table` of the frame `frame`. */
async function resourcesOf(store: FrameStore, frame: string, table: string) {
  const route = await store.resolveResourceInvocation(frame);
  return relationResources(route.parameterized.relations.get(table)!.viewRelation);
}

function build(resource: ResourceNode): RollupOffer {
  return clickhouseRollupOffer(resource, DEPLOYMENT);
}

/** The ClickHouse SQL of `node`. */
function text(node: Parameters<typeof clickhouseDialect.render>[0]): string {
  return clickhouseDialect.render(node).sql;
}

/** The source scalar behind a name, as its kind or `column`. */
function scalarOf(scalar: RollupOfferMeasure['scalar']): string {
  if (scalar === null) {
    return 'column';
  }
  return scalar instanceof ViewMeasureScalarNode ? 'measure' : 'scalar';
}

/** The names part of an offer as plain rows. */
function serializeNames(offer: RollupOffer) {
  return {
    dimensions: Object.fromEntries(
      [...offer.dimensions.values()].map((named) => [
        named.name,
        `${named.origin} ${scalarOf(named.scalar)}`,
      ]),
    ),
    measures: Object.fromEntries(
      [...offer.measures.values()].map((named) => [
        named.name,
        `${named.origin} ${scalarOf(named.scalar)}`,
      ]),
    ),
    where: offer.where.map(({ node, names }) => `${text(node)} reads ${[...names].join(', ')}`),
  };
}

/** An offer as plain rows: names, reads rendered to SQL, variants and refusals. */
function serializeOffer(offer: RollupOffer) {
  const { planned } = offer;
  const relation = planned.relation;
  const reads = relation === undefined ? new Map() : relation.scalars;
  return {
    dimensions: Object.fromEntries(
      [...planned.dimensions.values()].map((dimension) => [
        dimension.name,
        `${dimension.origin} ${scalarOf(dimension.scalar)} series=${dimension.series} epoch=${dimension.epoch}`,
      ]),
    ),
    derived: Object.fromEntries(
      [...planned.derived.values()].map((derived) => [
        derived.name,
        'refused' in derived
          ? `refused: ${derived.refused}`
          : `${text(derived.body)} reads ${derived.reads.join(', ')} series=${derived.series} epoch=${derived.epoch}`,
      ]),
    ),
    measures: Object.fromEntries(
      [...planned.measures.values()].map((measure) => [
        measure.name,
        'refused' in measure
          ? `${measure.origin} ${scalarOf(measure.scalar)} refused: ${measure.refused}`
          : {
              from: `${measure.origin} ${scalarOf(measure.scalar)}`,
              columns: measure.read.columns,
              scalars: measure.read.scalars,
              requires: measure.read.requires,
            },
      ]),
    ),
    where: offer.where.map(({ node, names }) => `${text(node)} reads ${[...names].join(', ')}`),
    filters: planned.filters.map(({ column, condition }) => `${column} = ${text(condition.node)}`),
    computed: planned.computed.map(
      ({ condition, expression }) => `${text(condition.node)} computed by ${text(expression)}`,
    ),
    variants: planned.variants.map((variant) =>
      'refused' in variant
        ? { name: variant.name, finer: variant.finer, refused: variant.refused }
        : {
            name: variant.name,
            finer: variant.finer,
            grainMs: variant.grainMs,
            target: variant.target,
          },
    ),
    relation:
      relation === undefined
        ? undefined
        : {
            table: relation.table,
            timestamp: relation.timestamp === undefined ? undefined : text(relation.timestamp),
            scalars: Object.fromEntries(
              [...reads].map(([name, scalar]) => [name, text(scalar.expression)]),
            ),
          },
  };
}

/** The hashes installation derives for every rollup variant of `store`, by declared name. */
async function installedHashes(store: FrameStore): Promise<Record<string, string>> {
  const { tables, views } = await store.resourceDeclarations();
  // Installation reads only enabled declarations; the offer covers disabled ones too.
  const declarations = new Map(
    [...tables.values()].flat().map((declaration) => [declaration.name, declaration]),
  );
  const shapes = clickhouseRollupShapes(
    { deployment: DEPLOYMENT, tables: views, declarations },
    DEPLOYMENT,
  );
  return Object.fromEntries(
    [...shapes].flatMap(([name, shape]) => ('shape' in shape ? [[name, shape.shape.hash]] : [])),
  );
}

/** The calls of `ParameterizedViewRelationNode.lower`, which planning a rollup's measures makes. */
function relationLowerings(accounting: NodeAccounting): number {
  return accounting
    .report()
    .methods.filter(
      ({ className, method }) =>
        className === 'ParameterizedViewRelationNode' && method === 'lower',
    )
    .reduce((total, { calls }) => total + calls, 0);
}

describe('clickhouseRollupOffer', () => {
  it('reads the names of an offer and answers which aggregates it could serve without planning a measure', async () => {
    const store = await fixtureStore();
    const [red] = await resourcesOf(store, 'views/spans', 'spans');
    const accounting = enableNodeAccounting();
    try {
      const offer = rollupOffer(red!, build)!;
      const names = serializeNames(offer);
      const serves = Object.fromEntries(
        [
          'Requests',
          'SlowCount',
          'ErrorRate',
          'Errors',
          'SuccessRate',
          'ExactLatency',
          'Route',
        ].map((name) => [name, offer.serves(name)]),
      );
      const unplanned = relationLowerings(accounting);
      void offer.planned;
      const planned = relationLowerings(accounting);
      void offer.planned;
      expect({
        names,
        serves,
        lowerings: {
          names: unplanned,
          planned: planned > 0,
          again: relationLowerings(accounting) === planned,
        },
      }).toMatchSnapshot();
    } finally {
      disableNodeAccounting();
    }
  });

  it('offers the names, reads, where and variants of a rollup with scalar dimensions and an as aggregate', async () => {
    const store = await fixtureStore();
    const [red] = await resourcesOf(store, 'views/spans', 'spans');
    expect(serializeOffer(rollupOffer(red!, build)!)).toMatchSnapshot();
  });

  it('refuses a measure the target cannot read back and every variant installation refuses', async () => {
    const store = await fixtureStore();
    const [, , exact] = await resourcesOf(store, 'views/spans', 'spans');
    expect(serializeOffer(rollupOffer(exact!, build)!)).toMatchSnapshot();
  });

  it('requires a series read to group within the series and offers the dimensions that keep it whole', async () => {
    const store = await fixtureStore();
    const [series] = await resourcesOf(store, 'views/metrics', 'sums');
    expect(serializeOffer(rollupOffer(series!, build)!)).toMatchSnapshot();
  });

  it('serves an expression scalar over stored measures, which the view table classifies as an aggregate', async () => {
    const store = await fixtureStore();
    const [levels] = await resourcesOf(store, 'views/hosts', 'hosts');
    expect(serializeOffer(rollupOffer(levels!, build)!).measures).toMatchSnapshot();
  });

  it('derives the scalars that read only dimensions listed by their source names, and defines them on the target', async () => {
    const store = await fixtureStore();
    const [levels] = await resourcesOf(store, 'views/hosts', 'hosts');
    const offer = rollupOffer(levels!, build)!;
    const { derived, relation } = serializeOffer(offer);
    expect({
      names: Object.fromEntries(
        [...offer.derived.values()].map(({ name, reads, through }) => [name, { reads, through }]),
      ),
      derived,
      relation: Object.fromEntries(
        Object.entries(relation!.scalars).filter(([name]) => name in derived),
      ),
    }).toMatchSnapshot();
  });

  it('computes the condition of a measure filter from a dimension under as, which stores no filter column', async () => {
    const store = await fixtureStore();
    const [, computed] = await resourcesOf(store, 'views/spans', 'spans');
    const { filters, computed: conditions } = serializeOffer(rollupOffer(computed!, build)!);
    expect({ filters, conditions }).toMatchInlineSnapshot(`
      {
        "conditions": [
          "StatusCode = 'Error' computed by IsError",
        ],
        "filters": [],
      }
    `);
  });

  it('indexes the dimensions that store an expression and the stored conjuncts by definition key', async () => {
    const store = await fixtureStore();
    const [red, computed] = await resourcesOf(store, 'views/spans', 'spans');
    // Each expression as a level over the source table writes it, keyed with the table's keys.
    const written = [
      "ResourceAttributes['service.name']",
      'Duration > 1000000000',
      '1000000000 < Duration',
      "equals('Error', StatusCode)",
      'StatusCode',
      "Route != ''",
      "SpanAttributes['http.route'] != ''",
      "ServiceName != ''",
      "SpanKind = 'Server'",
      "StatusCode = 'Ok'",
    ];
    const lookup = (resource: ResourceNode) => {
      const offer = rollupOffer(resource, build)!;
      const keys = declaredTableKeys(resource.table.table);
      if ('refused' in keys) {
        throw new Error(keys.refused);
      }
      const { planned } = offer;
      return {
        keysDefinitions: planned.keysDefinitions,
        written: Object.fromEntries(
          written.map((sql) => {
            const key = keys.keys.key(
              clickhouseDialect.parseExpressionOrThrow(resource.table.table.cached, sql),
            )!;
            return [
              sql,
              planned.dimensionDefinedAs(key) ?? (planned.storesWhere(key) ? 'stored where' : '-'),
            ];
          }),
        ),
      };
    };
    expect({ red: lookup(red!), computed: lookup(computed!) }).toMatchInlineSnapshot(`
      {
        "computed": {
          "keysDefinitions": true,
          "written": {
            "1000000000 < Duration": "-",
            "Duration > 1000000000": "-",
            "ResourceAttributes['service.name']": "ServiceName",
            "Route != ''": "-",
            "ServiceName != ''": "-",
            "SpanAttributes['http.route'] != ''": "-",
            "SpanKind = 'Server'": "stored where",
            "StatusCode": "-",
            "StatusCode = 'Ok'": "-",
            "equals('Error', StatusCode)": "IsError",
          },
        },
        "red": {
          "keysDefinitions": true,
          "written": {
            "1000000000 < Duration": "-",
            "Duration > 1000000000": "Slow",
            "ResourceAttributes['service.name']": "ServiceName",
            "Route != ''": "stored where",
            "ServiceName != ''": "stored where",
            "SpanAttributes['http.route'] != ''": "stored where",
            "SpanKind = 'Server'": "stored where",
            "StatusCode": "-",
            "StatusCode = 'Ok'": "-",
            "equals('Error', StatusCode)": "-",
          },
        },
      }
    `);
  });

  it('serves a measure over a scalar name from the state stored for the measure over its definition', async () => {
    const store = await fixtureStore();
    const [errors] = await resourcesOf(store, 'views/errors', 'errors');
    const { measures } = serializeOffer(rollupOffer(errors!, build)!);
    expect(measures).toMatchInlineSnapshot(`
      {
        "ApiRequests": {
          "columns": [
            "Requests__0",
            "ServiceName",
          ],
          "from": "served scalar",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "scalars": [
            "ApiRequests",
          ],
        },
        "ErrorTime": {
          "columns": [
            "ErrorTime__sum",
          ],
          "from": "declared measure",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "scalars": [
            "ErrorTime",
          ],
        },
        "NamedErrorTime": {
          "columns": [
            "ErrorTime__sum",
          ],
          "from": "served measure",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "scalars": [
            "NamedErrorTime",
          ],
        },
        "Requests": {
          "columns": [
            "Requests__0",
          ],
          "from": "declared scalar",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "scalars": [
            "Requests",
          ],
        },
      }
    `);
  });

  it('serves an aggregate scalar from the states of its calls, and a conditional call over dimensions from its unconditional state', async () => {
    const store = await fixtureStore();
    const [errors] = await resourcesOf(store, 'views/errors', 'errors');
    const offer = rollupOffer(errors!, build)!;
    const reads = offer.planned.relation!.scalars;
    expect(
      Object.fromEntries(
        ['ErrorCount', 'ApiRequests', 'SlowRequests', 'TotalDuration'].map((name) => {
          const measure = offer.planned.measures.get(name);
          return [
            name,
            {
              serves: offer.serves(name),
              read:
                measure === undefined || 'refused' in measure
                  ? null
                  : { columns: measure.read.columns, sql: text(reads.get(name)!.expression) },
            },
          ];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "ApiRequests": {
          "read": {
            "columns": [
              "Requests__0",
              "ServiceName",
            ],
            "sql": "sumIf(Requests__0, ServiceName = 'api')",
          },
          "serves": true,
        },
        "ErrorCount": {
          "read": null,
          "serves": true,
        },
        "SlowRequests": {
          "read": null,
          "serves": true,
        },
        "TotalDuration": {
          "read": null,
          "serves": true,
        },
      }
    `);
  });

  it('gives each variant the hash installation records', async () => {
    const store = await fixtureStore(ENABLED);
    const installed = await installedHashes(store);
    const offers = await Promise.all(
      [
        ['views/spans', 'spans'],
        ['views/metrics', 'sums'],
      ].map(async ([frame, table]) => {
        const route = await store.resolveResourceInvocation(frame!);
        return rollupOffers(route.parameterized.relations.get(table!)!.viewRelation, build);
      }),
    );
    const offered = Object.fromEntries(
      offers
        .flat()
        .flatMap((offer) =>
          offer.planned.variants.flatMap((variant) =>
            'hash' in variant ? [[variant.name, variant.hash] as const] : [],
          ),
        ),
    );
    expect(Object.keys(installed).sort()).toEqual([
      '@frames/views/metrics/acceleration.resources.json#series/1m',
      '@frames/views/spans/acceleration.resources.json#computed/1m',
      '@frames/views/spans/acceleration.resources.json#red/15m',
      '@frames/views/spans/acceleration.resources.json#red/1h',
      '@frames/views/spans/acceleration.resources.json#red/1m',
      '@frames/views/spans/acceleration.resources.json#red/5m',
    ]);
    expect(offered).toEqual(installed);
  });

  it('lists the target columns a level reads for a demand and refuses a name the rollup lacks', async () => {
    const store = await fixtureStore();
    const [red] = await resourcesOf(store, 'views/spans', 'spans');
    const { planned } = rollupOffer(red!, build)!;
    expect({
      errorRate: planned.columns(['ServiceName'], ['ErrorRate'], []),
      served: planned.columns([], ['SuccessRate'], []),
      missingDimension: planned.columns(['Route'], ['Requests'], []),
      missingMeasure: planned.columns([], ['Latency'], []),
    }).toMatchSnapshot();
  });

  it('builds a table spec over the target with the bucket as its timestamp', async () => {
    const store = await fixtureStore();
    const [red] = await resourcesOf(store, 'views/spans', 'spans');
    const relation = rollupOffer(red!, build)!.planned.relation!;
    const specs = relation.specs(clickhouseDialect, tableSpecs);
    expect({
      table: specs.base.table,
      aggregates: [...specs.base.aggregates.keys()].sort(),
      scalars: [...specs.base.scalars.keys()].sort(),
      window: specs.windowPredicate === undefined ? undefined : text(specs.windowPredicate),
    }).toMatchSnapshot();
  });

  it('keeps the offer on the resource node, so a second read builds nothing', async () => {
    const store = await fixtureStore();
    const [red] = await resourcesOf(store, 'views/spans', 'spans');
    const first = rollupOffer(red!, build)!;
    const planned = first.planned;
    let builds = 0;
    const counted = (resource: ResourceNode) => {
      builds++;
      return build(resource);
    };
    const second = rollupOffer(red!, counted)!;
    expect({ same: second === first, builds, plannedOnce: second.planned === planned }).toEqual({
      same: true,
      builds: 0,
      plannedOnce: true,
    });
  });
});

describe.skipIf(process.env['NOEMATA_ROLLUP_BENCH'] !== '1')('rollup offer benchmark', () => {
  it('reports the time to build the names and the planned part of an offer with 4 variants and to read each again', async () => {
    const runs = 20;
    const reads = 1000;
    const totals = { names: 0, planned: 0, namesAgain: 0, plannedAgain: 0 };
    for (let run = 0; run < runs; run++) {
      const store = await fixtureStore();
      const [red] = await resourcesOf(store, 'views/spans', 'spans');
      let start = performance.now();
      const offer = rollupOffer(red!, build)!;
      totals.names += performance.now() - start;
      start = performance.now();
      const planned = offer.planned;
      totals.planned += performance.now() - start;
      start = performance.now();
      for (let read = 0; read < reads; read++) {
        if (rollupOffer(red!, build) !== offer) {
          throw new Error('The second read built another offer.');
        }
      }
      totals.namesAgain += (performance.now() - start) / reads;
      start = performance.now();
      for (let read = 0; read < reads; read++) {
        if (offer.planned !== planned) {
          throw new Error('The second read planned the offer again.');
        }
      }
      totals.plannedAgain += (performance.now() - start) / reads;
    }
    const ms = (total: number) => (total / runs).toFixed(3);
    const us = (total: number) => ((total / runs) * 1000).toFixed(3);
    // eslint-disable-next-line no-console -- the benchmark runs only with NOEMATA_ROLLUP_BENCH=1 and reports its numbers.
    console.log(
      `names ${ms(totals.names)} ms, planned (4 variants) ${ms(totals.planned)} ms, names again ${us(totals.namesAgain)} us, planned again ${us(totals.plannedAgain)} us`,
    );
  });
});
