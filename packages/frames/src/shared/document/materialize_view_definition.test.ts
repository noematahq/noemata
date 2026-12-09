import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type {
  ViewDefinition,
  ViewTimeseriesScalar,
} from '@noemata/frames-schema/view/view_definition.ts';
import type { ViewDefinitionOverride } from '@noemata/frames-schema/override/frame_definition_override.ts';
import { viewMeasureOf } from '@noemata/frames-schema/view/measure/measure_node.ts';
import { valueKey } from '@noemata/sql/query_node_key.ts';
import { FrameViews } from '../testing/frame_views.ts';
import { ViewResolutionError } from '../view/resolve/view_resolution_error.ts';
import { ViewExpressionScalarNode } from '../view/model/view_scalar_node.ts';
import { applyOverlay, frameOverlay } from '../override/apply_overlay.ts';
import { mergeViewDefinition } from '../override/merge_frame_definition.ts';
import { TEST_VIEW_DIALECT } from '../testing/test_view_dialect.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { frameDocumentKind } from './frame_document_kind.ts';
import { materializeViewDefinition } from './materialize_view_definition.ts';
import {
  ParameterizedViewDefinitionNode,
  type ViewDefinitionNode,
} from './view_definition_node.ts';
import {
  ViewImportDefinitionNode,
  ViewParameterizedTableDefinitionNode,
  ViewTableDefinitionNode,
  ViewTimeseriesDefinitionNode,
} from './view_relation_definition_node.ts';
import { ViewScalarsDefinitionNode } from './view_scalars_definition_node.ts';
import { MergedDocument } from './merged_document.ts';

/** Authored SQL text at `pointer`, as a document materializes it. */
function authored(text: string, pointer: string): QueryExpressionNode {
  return q.uncached.authored(testInterning.cached.syntax.expression(text), pointer);
}

/** The pointer an authored node records. */
function pointerOf(node: QueryExpressionNode): string | undefined {
  return node.kind === 'authored' ? node.body.pointer : undefined;
}

/** The `table` or `timeseries` body of the `tables` entry `name`. */
function tableBody(view: ViewDefinitionNode, name: string) {
  const entry = view.tables.get(name)!;
  return entry instanceof ViewParameterizedTableDefinitionNode ? entry.body.table.body : entry.body;
}

/** The pointer of the `with` map that {@link definitions} materializes. */
const WITH = '/view/tables/t/timeseries/with';

/** Each definition as `[name, title, body, format]`, in authored order. */
function definitions(withObj: Record<string, ViewTimeseriesScalar>): unknown[][] {
  const view = materializeViewDefinition(
    testInterning.cached,
    { tables: { t: { timeseries: { timestamp: 'ts', identity: ['id'], with: withObj } } } },
    [],
    null,
  );
  return [...tableBody(view, 't').scalars!.definitions].map(([name, definition]) => [
    name,
    definition.title,
    'measure' in definition ? viewMeasureOf(definition.measure) : definition.expression,
    definition.format,
  ]);
}

test('a with entry is a definition titled by its name, or by its own title and format', () => {
  expect(
    definitions({
      Device: "Attributes['device']",
      Model: { value: { expression: 'm', title: 'Model name', format: 'bytes' } },
      Frame: { literal: '@noemata' },
      Limit: { literal: 10 },
      Service: { identifier: 'ServiceName' },
      Frames: { array: [{ literal: '' }, { identifier: '_host_frame_id' }] },
    }),
  ).toEqual([
    ['Device', 'Device', authored("Attributes['device']", `${WITH}/Device`), undefined],
    ['Model', 'Model name', authored('m', `${WITH}/Model/value/expression`), 'bytes'],
    [
      'Frame',
      'Frame',
      q.uncached.authored(q.uncached.string('@noemata'), `${WITH}/Frame`),
      undefined,
    ],
    ['Limit', 'Limit', q.uncached.authored(q.uncached.number(10), `${WITH}/Limit`), undefined],
    [
      'Service',
      'Service',
      q.uncached.authored(q.uncached.ident('ServiceName'), `${WITH}/Service`),
      undefined,
    ],
    [
      'Frames',
      'Frames',
      q.uncached.authored(
        q.uncached.list([q.uncached.string(''), q.uncached.ident('_host_frame_id')]),
        `${WITH}/Frames`,
      ),
      undefined,
    ],
  ]);
});

test('documents that author one text share its interned node', () => {
  const [first, second] = ['@frames/a.frame.json', '@frames/b.frame.json'].map((path) => {
    const doc = documentFromDefinition(
      frameDocumentKind,
      { view: { tables: { spans: { table: { where: "SpanKind = 'SERVER'" } } } } },
      { path },
    );
    return tableBody(doc.definitionNode.view, 'spans').where!;
  });
  if (first!.kind !== 'authored' || second!.kind !== 'authored') {
    throw new Error('Expected authored predicates');
  }
  // `documentFromDefinition` parses into the test table.
  const syntax = testInterning.cached.syntax.expression("SpanKind = 'SERVER'").body.syntax;
  expect({
    distinct: first !== second,
    child: first!.body.expression === second!.body.expression,
    interned:
      first!.body.expression === testInterning.cached.syntax.expression("SpanKind = 'SERVER'"),
    parsed: testDialect.readSyntax(syntax) === testDialect.readSyntax(syntax),
  }).toEqual({ distinct: true, child: true, interned: true, parsed: true });
});

test('a measure entry keeps its node and carries its presentation onto the definition', () => {
  const measure = {
    counter: { value: 'Value', title: 'Received', format: 'bytes', temporality: 'cumulative' },
  } as const;
  expect(definitions({ NetRxBytes: measure })).toEqual([
    ['NetRxBytes', 'Received', measure, 'bytes'],
  ]);
  expect(definitions({ Bytes: { level: { value: 'Value', combine: 'sum' } } })).toEqual([
    ['Bytes', 'Bytes', { level: { value: 'Value', combine: 'sum' } }, undefined],
  ]);
});

test('a malformed with entry is kept by name beside the definitions and the registry names it', async () => {
  // The pre-`value` shape, which a user workspace frame may still carry, and
  // a measure kind whose body is not an object.
  const view = {
    tables: {
      t: {
        table: {
          with: {
            Ok: 'Duration',
            P95: { expression: 'quantile(0.95)(D)' },
            Bad: { counter: null },
          },
        },
      },
    },
  };
  const doc = MergedDocument.fromText(frameDocumentKind, JSON.stringify({ view }), {
    path: '@frames/t.frame.json',
    cached: testInterning.cached,
  });
  const scalars = tableBody(doc.definitionNode.view, 't').scalars!;
  expect([...scalars.definitions.keys()]).toEqual(['Ok']);
  expect(scalars.malformed).toEqual(['P95', 'Bad']);
  expect(doc.definition.view).toEqual(view);
  await expect(new FrameViews(async () => doc, TEST_VIEW_DIALECT).view(doc)).rejects.toThrowError(
    /Scalar "P95" is an object with no kind/,
  );
});

test('an overlay repairs a malformed base entry', async () => {
  const base = MergedDocument.fromText(
    frameDocumentKind,
    JSON.stringify({
      view: { tables: { t: { table: { with: { Ok: 'Duration', Bad: { expression: 'x' } } } } } },
    }),
    { path: '@frames/t.frame.json', cached: testInterning.cached },
  );
  const merged = applyOverlay(
    frameOverlay,
    base,
    JSON.stringify({
      view: { tables: { t: { table: { with: { Bad: { value: { expression: 'x' } } } } } } },
    }),
    '@frames/t.frame.overrides.json',
  );
  const scalars = tableBody(merged.definitionNode.view, 't').scalars!;
  expect(scalars.malformed).toEqual([]);
  expect([...scalars.definitions.keys()]).toEqual(['Ok', 'Bad']);
  const view = await new FrameViews(async () => merged, TEST_VIEW_DIALECT).view(merged);
  expect([...view.relations.get('t')!.scalars.keys()]).toEqual(['Ok', 'Bad']);
});

test.each<[string, unknown, unknown]>([
  ['a body that is null', { table: null }, { table: { from: 'spans', where: 'a = 1' } }],
  ['a field of another type', { table: { where: 5 } }, { table: { where: 'a = 1' } }],
])(
  'the merged value decides what is malformed: an overlay completes %s',
  async (_, entry, patch) => {
    const base = MergedDocument.fromText(
      frameDocumentKind,
      JSON.stringify({ view: { tables: { spans: { table: {} }, t: entry } } }),
      { path: '@frames/t.frame.json', cached: testInterning.cached },
    );
    const merged = applyOverlay(
      frameOverlay,
      base,
      JSON.stringify({ view: { tables: { t: patch } } }),
      '@frames/t.frame.overrides.json',
    );
    expect(base.definitionNode.view.malformed).toHaveLength(1);
    expect(merged.definitionNode.view.malformed).toEqual([]);
    expect(pointerOf(tableBody(merged.definitionNode.view, 't').where!)).toBe(
      '/view/tables/t/table/where',
    );
    const view = await new FrameViews(async () => merged, TEST_VIEW_DIALECT).view(merged);
    expect([...view.relations.keys()]).toContain('t');
  },
);

test('an overlay that leaves a malformed base value in place keeps it malformed', () => {
  const base = MergedDocument.fromText(
    frameDocumentKind,
    JSON.stringify({ view: { tables: { t: { table: { where: 5, timestamp: 'ts' } } } } }),
    { path: '@frames/t.frame.json', cached: testInterning.cached },
  );
  const merged = applyOverlay(
    frameOverlay,
    base,
    JSON.stringify({ view: { tables: { t: { table: { timestamp: 'other' } } } } }),
    '@frames/t.frame.overrides.json',
  );
  expect(merged.definitionNode.view.malformed).toEqual(['/view/tables/t/table/where']);
});

test('document scalars are lazy nodes while authored JSON and locations remain intact', () => {
  const definition = {
    view: {
      tables: {
        spans: {
          table: {
            with: {
              DurationMs: {
                value: {
                  expression: 'Duration / 1000000',
                  title: 'Duration',
                  format: 'number' as const,
                },
              },
              Service: { identifier: 'ServiceName' },
              Constant: { literal: "x'); DROP TABLE spans; --" },
            },
          },
        },
      },
    },
  };
  const doc = documentFromDefinition(frameDocumentKind, definition, {
    path: '@frames/spans.frame.json',
  });
  const scalars = tableBody(doc.definitionNode.view, 'spans').scalars!;
  expect(scalars.body).toEqual({
    definitions: new Map([
      [
        'DurationMs',
        {
          expression: authored(
            'Duration / 1000000',
            '/view/tables/spans/table/with/DurationMs/value/expression',
          ),
          title: 'Duration',
          format: 'number',
        },
      ],
      [
        'Service',
        {
          expression: q.uncached.authored(
            q.uncached.ident('ServiceName'),
            '/view/tables/spans/table/with/Service',
          ),
          title: 'Service',
        },
      ],
      [
        'Constant',
        {
          expression: q.uncached.authored(
            q.uncached.string("x'); DROP TABLE spans; --"),
            '/view/tables/spans/table/with/Constant',
          ),
          title: 'Constant',
        },
      ],
    ]),
    malformed: [],
  });
  expect(doc.definition).toEqual(definition);
  const duration = scalars.definitions.get('DurationMs')!;
  if (!('expression' in duration)) {
    throw new Error('Expected an expression definition');
  }
  const pointer = pointerOf(duration.expression)!;
  expect(pointer).toBe('/view/tables/spans/table/with/DurationMs/value/expression');
  expect(doc.getLocation(pointer)).toMatchObject({ pointer });
});

test('fresh compilations and import paths share their source scalar nodes and parsed syntax', async () => {
  const source = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          spans: { table: { with: { DurationMs: 'Duration / 1000000' } } },
        },
      },
    },
    { path: '@frames/source.frame.json' },
  );
  const root = documentFromDefinition(
    frameDocumentKind,
    { view: { tables: {}, imports: { source: { tables: ['spans'] } } } },
    { path: '@frames/root.frame.json' },
  );
  const first = await new FrameViews(async () => source, TEST_VIEW_DIALECT).view(root);
  const second = await new FrameViews(async () => source, TEST_VIEW_DIALECT).view(root);
  const a = first.relations.get('spans')!.scalars.get('DurationMs')!;
  const b = second.relations.get('spans')!.scalars.get('DurationMs')!;
  if (!(a instanceof ViewExpressionScalarNode) || !(b instanceof ViewExpressionScalarNode)) {
    throw new Error('Expected expression');
  }
  const definition = tableBody(source.definitionNode.view, 'spans').scalars!.definitions.get(
    'DurationMs',
  )!;
  expect(a.body).toBe(definition);
  expect(b.expression).toBe(a.expression);
  expect(b.input.body).toBe(a.input.body);
});

test('overlays reuse unchanged scalar nodes and retain the source of replacements', () => {
  const base = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          spans: {
            table: {
              with: {
                DurationMs: 'Duration / 1000000',
                Service: 'ServiceName',
              },
            },
          },
        },
      },
    },
    { path: '@frames/spans.frame.json' },
  );
  const merged = applyOverlay(
    frameOverlay,
    base,
    JSON.stringify({
      view: {
        tables: {
          spans: {
            table: {
              with: {
                Service: 'lower(ServiceName)',
              },
            },
          },
        },
      },
    }),
    '@frames/spans.frame.overrides.json',
  );
  const before = tableBody(base.definitionNode.view, 'spans').scalars!.definitions;
  const after = tableBody(merged.definitionNode.view, 'spans').scalars!.definitions;
  expect(after.get('DurationMs')).toBe(before.get('DurationMs'));
  expect(after.get('Service')).not.toBe(before.get('Service'));
  const service = after.get('Service')!;
  const node = 'expression' in service ? service.expression : service.measure;
  expect(pointerOf(node)).toBe('/view/tables/spans/table/with/Service');
  expect(node).toEqual(authored('lower(ServiceName)', '/view/tables/spans/table/with/Service'));
});

test.each<[unknown, string[]]>([
  [undefined, ['/view']],
  [{ tables: null }, ['/view/tables']],
  [{ tables: { broken: null } }, ['/view/tables/broken']],
  [{ tables: { broken: { table: null } } }, ['/view/tables/broken']],
  [{ tables: { broken: { timeseries: null } } }, ['/view/tables/broken']],
  [{ tables: { broken: { parameterized_table: { parameters: [] } } } }, ['/view/tables/broken']],
  [
    {
      tables: {
        t: {
          timeseries: { from: 1, where: 2, with: 3, params: 4, timestamp: 5, identity: ['id', 6] },
        },
        p: { parameterized_table: { parameters: 'x', table: {} } },
      },
    },
    [
      '/view/tables/t/timeseries/from',
      '/view/tables/t/timeseries/with',
      '/view/tables/t/timeseries/where',
      '/view/tables/t/timeseries/params',
      '/view/tables/t/timeseries/timestamp',
      '/view/tables/t/timeseries/identity/1',
      '/view/tables/p/parameterized_table/parameters',
    ],
  ],
  [{ imports: { broken: null } }, ['/view/imports/broken']],
  [
    { imports: { a: { tables: 1, where: [] }, b: { tables: { x: null, y: { from: 2 } } } } },
    [
      '/view/imports/a/tables',
      '/view/imports/a/where',
      '/view/imports/b/tables/x',
      '/view/imports/b/tables/y/from',
    ],
  ],
  [{ tables: { t: { table: { with: { broken: { value: null } } } } } }, []],
])('records the stated values that match no authored form: %j', async (view, malformed) => {
  const doc = MergedDocument.fromText(frameDocumentKind, JSON.stringify({ view }), {
    path: '@frames/broken.frame.json',
    cached: testInterning.cached,
  });
  expect(doc.definition.view).toEqual(view);
  expect(doc.definitionNode.view.malformed).toEqual(malformed);
  if (malformed.length > 0) {
    const error: unknown = await new FrameViews(async () => doc, TEST_VIEW_DIALECT)
      .view(doc)
      .catch((caught: unknown) => caught);
    expect(ViewResolutionError.is(error) && [error.detail.kind, error.pointer]).toEqual([
      'malformed_definition',
      malformed[0],
    ]);
  }
});

test('an import that lists no tables does not compile', async () => {
  const doc = MergedDocument.fromText(
    frameDocumentKind,
    JSON.stringify({ view: { tables: {}, imports: { a: {} } } }),
    {
      path: '@frames/root.frame.json',
      cached: testInterning.cached,
    },
  );
  const imported = documentFromDefinition(
    frameDocumentKind,
    { view: { tables: {} } },
    { path: '@frames/a.frame.json' },
  );
  const error: unknown = await new FrameViews(async () => imported, TEST_VIEW_DIALECT)
    .view(doc)
    .catch((caught: unknown) => caught);
  expect(ViewResolutionError.is(error) && [error.detail.kind, error.pointer]).toEqual([
    'malformed_definition',
    '/view/imports/a/tables',
  ]);
});

test('predicates are nodes at their pointers, and an import shares the imported table’s nodes', async () => {
  const source = documentFromDefinition(
    frameDocumentKind,
    {
      scope: { where: "Tier = 'backend'" },
      view: { tables: { spans: { table: { where: "SpanKind = 'SERVER'" } } } },
    },
    { path: '@frames/source.frame.json' },
  );
  const root = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {},
        imports: {
          source: {
            tables: ['spans'],
            where: { sql: 'Env = {env:String}', parameters: { env: 'prod' } },
          },
        },
      },
    },
    { path: '@frames/root.frame.json' },
  );
  const spansWhere = tableBody(source.definitionNode.view, 'spans').where!;
  const importWhere = root.definitionNode.view.imports.get('source')!.body.where;
  expect({
    scope: source.definitionNode.scopeWhere,
    table: spansWhere,
    import: importWhere,
  }).toEqual({
    scope: authored("Tier = 'backend'", '/scope/where'),
    table: authored("SpanKind = 'SERVER'", '/view/tables/spans/table/where'),
    import: q.uncached.authored(
      q.cached.syntax.expression({ sql: 'Env = {env:String}', parameters: { env: 'prod' } }),
      '/view/imports/source/where',
    ),
  });

  const view = await new FrameViews(async () => source, TEST_VIEW_DIALECT).view(root);
  const { where } = view.relations.get('spans')!;
  expect(where.map((node) => [node, node === spansWhere])).toEqual([
    [importWhere, false],
    [spansWhere, true],
  ]);
});

test('an overlay’s scope.where replaces the base’s node and keeps it otherwise', () => {
  const base = documentFromDefinition(
    frameDocumentKind,
    { scope: { where: "Tier = 'backend'" }, view: { tables: {} } },
    { path: '@frames/spans.frame.json' },
  );
  const kept = applyOverlay(
    frameOverlay,
    base,
    JSON.stringify({ scope: { inherit: false } }),
    '@frames/spans.frame.overrides.json',
  );
  const replaced = applyOverlay(
    frameOverlay,
    base,
    JSON.stringify({ scope: { where: "Tier = 'cache'" } }),
    '@frames/spans.frame.overrides.json',
  );
  expect(kept.definitionNode.scopeWhere).toBe(base.definitionNode.scopeWhere);
  expect(replaced.definitionNode.scopeWhere).toEqual(authored("Tier = 'cache'", '/scope/where'));
});

test('series fields are nodes at their pointers', () => {
  const doc = documentFromDefinition(
    frameDocumentKind,
    {
      view: {
        tables: {
          gauges: {
            timeseries: {
              from: 'otel_metrics_gauge',
              timestamp: 'TimeUnix',
              identity: ['MetricName', 'Attributes'],
              accumulation_start: 'StartTimeUnix',
              descriptive: ['ServiceName'],
            },
          },
        },
      },
    },
    { path: '@frames/gauges.frame.json' },
  );
  const fields = '/view/tables/gauges/timeseries';
  expect(tableBody(doc.definitionNode.view, 'gauges')).toEqual({
    from: 'otel_metrics_gauge',
    where: undefined,
    scalars: undefined,
    params: undefined,
    timestamp: authored('TimeUnix', `${fields}/timestamp`),
    disableAutoScope: undefined,
    identity: [
      authored('MetricName', `${fields}/identity/0`),
      authored('Attributes', `${fields}/identity/1`),
    ],
    accumulationStart: authored('StartTimeUnix', `${fields}/accumulation_start`),
    descriptive: [authored('ServiceName', `${fields}/descriptive/0`)],
  });
});

/** The class names of each entry of `view`: the entry, a parameterized entry's body, and the `with` map. */
function entryClasses(view: ViewDefinitionNode): Record<string, string[]> {
  return Object.fromEntries(
    [...view.tables, ...view.imports].map(([name, entry]) => {
      const nodes =
        entry instanceof ViewParameterizedTableDefinitionNode
          ? [entry, entry.body.table, entry.body.table.body.scalars]
          : [entry, entry.body.scalars];
      return [name, nodes.flatMap((node) => (node === undefined ? [] : [node.constructor.name]))];
    }),
  );
}

test('each entry is a node of the class of its authored key', () => {
  const view: ViewDefinition = {
    imports: { source: { tables: { mine: { from: 'theirs', params: { p: { literal: 1 } } } } } },
    tables: {
      rows: { table: { with: { n: 'count()' } } },
      samples: { timeseries: { timestamp: 'ts', identity: ['id'], with: { v: 'max(Value)' } } },
      abstract: {
        parameterized_table: {
          parameters: ['frames'],
          timeseries: { timestamp: 'ts', identity: ['id'], with: { v: 'max(Value)' } },
        },
      },
    },
  };
  const plain = documentFromDefinition(
    frameDocumentKind,
    { view },
    { path: '@frames/a.frame.json' },
  );
  const parameterized = documentFromDefinition(
    frameDocumentKind,
    { scope: { params: ['ServiceName', { Pod: 'PodName' }] }, view },
    { path: '@frames/a/{ServiceName}.frame.json' },
  );
  const taken = plain.definitionNode.view.imports.get('source')!.body.tables;
  expect({
    classes: entryClasses(plain.definitionNode.view),
    taken: taken !== undefined && 'map' in taken ? [...taken.map] : taken,
    instances: [
      plain.definitionNode.view.tables.get('rows') instanceof ViewTableDefinitionNode,
      plain.definitionNode.view.tables.get('samples') instanceof ViewTimeseriesDefinitionNode,
      plain.definitionNode.view.imports.get('source') instanceof ViewImportDefinitionNode,
      tableBody(plain.definitionNode.view, 'samples').scalars instanceof ViewScalarsDefinitionNode,
    ],
    plain: plain.definitionNode.view instanceof ParameterizedViewDefinitionNode,
    params:
      parameterized.definitionNode.view instanceof ParameterizedViewDefinitionNode &&
      parameterized.definitionNode.view.params,
    sameKey: valueKey(plain.definitionNode.view) === valueKey(parameterized.definitionNode.view),
  }).toEqual({
    classes: {
      rows: ['ViewTableDefinitionNode', 'ViewScalarsDefinitionNode'],
      samples: ['ViewTimeseriesDefinitionNode', 'ViewScalarsDefinitionNode'],
      abstract: [
        'ViewParameterizedTableDefinitionNode',
        'ViewTimeseriesDefinitionNode',
        'ViewScalarsDefinitionNode',
      ],
      source: ['ViewImportDefinitionNode'],
    },
    taken: [
      [
        'mine',
        {
          from: 'theirs',
          params: new ViewScalarsDefinitionNode({
            definitions: new Map([
              [
                'p',
                {
                  expression: q.uncached.authored(
                    q.uncached.number(1),
                    '/view/imports/source/tables/mine/params/p',
                  ),
                  title: 'p',
                },
              ],
            ]),
            malformed: [],
          }),
          disableAutoScope: false,
        },
      ],
    ],
    instances: [true, true, true, true],
    plain: false,
    params: [
      { name: 'ServiceName', column: 'ServiceName' },
      { name: 'Pod', column: 'PodName' },
    ],
    sameKey: false,
  });
});

test('a merged view holds the base node of each entry the overlay leaves unchanged', () => {
  const view: ViewDefinition = {
    imports: {
      kept: { tables: ['a'], where: 'x = 1' },
      changed: { tables: ['b'], with: { n: 'count()' } },
    },
    tables: {
      kept: { table: { where: 'a = 1' } },
      changed: {
        timeseries: {
          timestamp: 'ts',
          identity: ['id'],
          where: 'b = 1',
          with: { v: 'max(Value)', w: { level: { value: 'Value', combine: 'sum' } } },
        },
      },
      replaced: { table: { where: 'c = 1', disable_auto_scope: true } },
      abstract: { parameterized_table: { parameters: ['p'], table: { where: 'd = p' } } },
    },
  };
  const overlay: ViewDefinitionOverride = {
    imports: { changed: { where: 'y = 2', with: { m: 'sum(1)' } } },
    tables: {
      changed: { timeseries: { identity: ['other'], with: { v: 'min(Value)' } } },
      replaced: { timeseries: { timestamp: 'ts', identity: ['id'] } },
      abstract: { parameterized_table: { table: { disable_auto_scope: true } } },
      added: { table: { from: 'kept' } },
    },
  };
  const base = documentFromDefinition(
    frameDocumentKind,
    { scope: { params: ['ServiceName'] }, view },
    { path: '@frames/a.frame.json' },
  );
  const merged = applyOverlay(
    frameOverlay,
    base,
    JSON.stringify({ view: overlay }),
    '@frames/a.frame.overrides.json',
  );
  const untouched = applyOverlay(
    frameOverlay,
    base,
    JSON.stringify({ view: {} }),
    '@frames/a.frame.overrides.json',
  );
  const params = [{ name: 'ServiceName', column: 'ServiceName' }];
  const fromMergedJSON = materializeViewDefinition(
    testInterning.cached,
    mergeViewDefinition(view, overlay),
    params,
    null,
  );
  const scalarsOf = (document: MergedDocument<'frame_definition'>) =>
    tableBody(document.definitionNode.view, 'changed').scalars!;
  expect({
    untouched: untouched.definitionNode.view === base.definitionNode.view,
    tables: [...merged.definitionNode.view.tables].map(([name, entry]) => [
      name,
      entry === base.definitionNode.view.tables.get(name),
    ]),
    imports: [...merged.definitionNode.view.imports].map(([name, entry]) => [
      name,
      entry === base.definitionNode.view.imports.get(name),
    ]),
    scalars: [...scalarsOf(merged).definitions].map(([name, definition]) => [
      name,
      definition === scalarsOf(base).definitions.get(name),
    ]),
    params:
      merged.definitionNode.view instanceof ParameterizedViewDefinitionNode &&
      merged.definitionNode.view.params,
    sameAsMergedJSON: valueKey(merged.definitionNode.view) === valueKey(fromMergedJSON),
  }).toEqual({
    untouched: true,
    tables: [
      ['kept', true],
      ['changed', false],
      ['replaced', false],
      ['abstract', false],
      ['added', false],
    ],
    imports: [
      ['kept', true],
      ['changed', false],
    ],
    scalars: [
      ['v', false],
      ['w', true],
    ],
    params,
    sameAsMergedJSON: true,
  });
});

test('a merge with other params builds a node with those params over the entries of the base', () => {
  const view: ViewDefinition = { tables: { rows: { table: { from: 'spans' } } } };
  const base = materializeViewDefinition(
    testInterning.cached,
    view,
    [{ name: 'Service', column: 'service' }],
    null,
  );
  const renamed = [{ name: 'Service', column: 'service_name' }];
  const merge = (params: typeof renamed) =>
    materializeViewDefinition(testInterning.cached, view, params, { view, node: base });
  const same = merge([{ name: 'Service', column: 'service' }]);
  const changed = merge(renamed);
  const removed = merge([]);
  expect({
    same: same === base,
    changed: {
      node: changed !== base,
      params: changed.params,
      tables: changed.tables === base.tables,
      rows: changed.tables.get('rows') === base.tables.get('rows'),
    },
    removed: {
      parameterized: removed instanceof ParameterizedViewDefinitionNode,
      params: removed.params,
      tables: removed.tables === base.tables,
    },
  }).toEqual({
    same: true,
    changed: { node: true, params: renamed, tables: true, rows: true },
    removed: { parameterized: false, params: [], tables: true },
  });
});
