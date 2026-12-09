import { describe, it, expect } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { ViewTaggedQuery } from '@noemata/frames-schema/view/view_from.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { rootSpec } from '../../testing/compile_view.ts';
import { predicateText } from '../../testing/predicate_text.ts';
import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import { ViewTableDefinitionNode } from '../../document/view_relation_definition_node.ts';
import type { FrameDocumentResolver } from '../../document/frame_document_resolver.ts';
import {
  ACTIVE_PARTS_LEVEL as activePartsLevel,
  partEventsJoin,
} from '../../testing/view_fixtures.ts';
import type { ViewNode } from '../model/view_node.ts';
import { viewScope } from '../model/view_scope.ts';
import { TEST_VIEW_DIALECT } from '../../testing/test_view_dialect.ts';
import type { MergedDocument } from '../../document/merged_document.ts';
import { documentFromDefinition } from '../../testing/document_from_definition.ts';
import { FrameViews } from '../../testing/frame_views.ts';
import { detectAliasCaptureHazards } from './detect_alias_capture.ts';
import { ViewResolutionError } from './view_resolution_error.ts';

interface SerializedScalar {
  title: string;
  /** The measure's declaration when the scalar is one, else its SQL. */
  expression?: QueryFragment;
  measure?: unknown;
  format?: unknown;
}

interface SerializedTable {
  /** The physical table, surfaced only when it differs from the alias key. */
  table?: string;
  /** The tagged `from`, with the physical root in place. */
  relation?: ViewTaggedQuery;
  /** The aliases this table derives from, nearest first. */
  ancestors?: readonly string[];
  where?: QueryFragment;
  timestamp?: string;
  /** The resolved sample shape, present exactly for a `timeseries` alias. */
  timeseries?: { identity: string[]; accumulation_start?: string };
  scalars: Record<string, SerializedScalar>;
  disable_auto_scope?: true;
}

interface SerializedView {
  tables: Record<string, SerializedTable>;
}

/** A scalar's expression as a serialised `QueryFragment`: text as-is, a node rendered. */
function serializeExpression(expression: string | QueryExpressionNode): QueryFragment {
  if (typeof expression === 'string') {
    return expression;
  }
  if (expression.kind === 'authored') {
    return serializeExpression(expression.body.expression);
  }
  if (expression.kind === 'syntax' && expression.body.parameters === undefined) {
    return expression.text;
  }
  return testDialect.render(expression);
}

function serialize(view: ViewNode): SerializedView {
  const tables: Record<string, SerializedTable> = {};
  for (const alias of [...view.relations.keys()].sort()) {
    const table = view.relations.get(alias)!;
    const scalars: Record<string, SerializedScalar> = {};
    for (const scalarName of [...table.scalars.keys()].sort()) {
      const scalar = table.scalars.get(scalarName)!;
      scalars[scalarName] = {
        title: scalar.title,
        ...('measure' in scalar
          ? { measure: scalar.measure }
          : { expression: serializeExpression(scalar.expression) }),
        ...(scalar.format !== undefined ? { format: scalar.format } : {}),
      };
    }
    tables[alias] = {
      // The physical table defaults to the alias — surface it only when distinct.
      ...(table.table !== alias ? { table: table.table } : {}),
      ...(table.relation !== undefined ? { relation: table.relation } : {}),
      ...(view.ancestors.has(alias) ? { ancestors: view.ancestors.get(alias) } : {}),
      // The binding's WHERE is a node; render it to SQL for a readable diff.
      ...(table.predicate !== undefined ? { where: testDialect.render(table.predicate) } : {}),
      ...(table.timestamp !== undefined ? { timestamp: predicateText(table.timestamp) } : {}),
      ...(table.timeseries !== undefined
        ? {
            timeseries: {
              identity: table.timeseries.identity.map(predicateText),
              ...(table.timeseries.accumulationStart !== undefined
                ? { accumulation_start: predicateText(table.timeseries.accumulationStart) }
                : {}),
            },
          }
        : {}),
      scalars,
      ...(table.disableAutoScope === true ? { disable_auto_scope: true } : {}),
    };
  }
  return { tables };
}

function makeFrame(
  name: string,
  view: ViewDefinition,
  scope?: FrameDefinition['scope'],
): MergedDocument<'frame_definition'> {
  const definition: FrameDefinition = {
    view,
    ...(scope ? { scope } : {}),
  };
  return documentFromDefinition(frameDocumentKind, definition, {
    path: `@frames/${name}.frame.json`,
  });
}

function makeResolver(
  frames: Record<string, MergedDocument<'frame_definition'>>,
): FrameDocumentResolver {
  return async (name) => {
    const doc = frames[name];
    if (!doc) {
      throw new Error(`unexpected frame lookup: ${name}`);
    }
    return doc;
  };
}

const noopResolver: FrameDocumentResolver = async (name) => {
  throw new Error(`unexpected frame lookup: ${name}`);
};

async function runWithView(view: ViewDefinition, resolver: FrameDocumentResolver = noopResolver) {
  const doc = makeFrame('root', view);
  return serialize(await new FrameViews(resolver, TEST_VIEW_DIALECT).view(doc));
}

describe('resolveViewNode', () => {
  describe('basic shape', () => {
    it('compiles a single direct table source', async () => {
      const view: ViewDefinition = { tables: { requests: { table: {} } } };

      expect(await runWithView(view)).toEqual({
        tables: { requests: { scalars: {} } },
      });
    });

    it('returns an empty result for a view with zero tables', async () => {
      expect(await runWithView({ tables: {} })).toEqual({ tables: {} });
    });

    it('preserves title and format on scalar bindings', async () => {
      const view: ViewDefinition = {
        tables: {
          requests: {
            table: {
              with: {
                p95: {
                  value: {
                    expression: 'quantile(0.95)(duration)',
                    title: '95th',
                    format: { duration: { input: 'milliseconds' } },
                  },
                },
              },
            },
          },
        },
      };

      expect(await runWithView(view)).toEqual({
        tables: {
          requests: {
            scalars: {
              p95: {
                title: '95th',
                expression: 'quantile(0.95)(duration)',
                format: { duration: { input: 'milliseconds' } },
              },
            },
          },
        },
      });
    });
  });

  describe('alias vs physical table', () => {
    it('names the CTE by its alias, reading a distinct physical table', async () => {
      const view: ViewDefinition = {
        tables: { errors: { table: { from: 'otel_logs', where: "SeverityText = 'ERROR'" } } },
      };

      expect(await runWithView(view)).toEqual({
        tables: {
          errors: {
            table: 'otel_logs',
            where: { sql: "SeverityText = 'ERROR'" },
            scalars: {},
          },
        },
      });
    });

    // The alias key `otel_logs` makes this a *derivation* (`table` resolves
    // alias-first), which is what the emitted SQL has always done — ClickHouse
    // resolves the sibling CTE inside `errors`'s FROM. The bare parent
    // contributes no WHERE and no scalars, so the binding is unchanged beyond
    // the recorded lineage.
    it('reads a bare same-named alias as a derivation, not a second physical binding', async () => {
      const view: ViewDefinition = {
        tables: {
          otel_logs: { table: {} },
          errors: { table: { from: 'otel_logs', where: "SeverityText = 'ERROR'" } },
        },
      };

      expect(await runWithView(view)).toEqual({
        tables: {
          errors: {
            table: 'otel_logs',
            ancestors: ['otel_logs'],
            where: { sql: "SeverityText = 'ERROR'" },
            scalars: {},
          },
          otel_logs: { scalars: {} },
        },
      });
    });
  });

  describe('table-level with', () => {
    it('allows the same scalar name on different tables with different expressions', async () => {
      const view: ViewDefinition = {
        tables: {
          users: { table: { with: { duration: 'avg(login_ms)' } } },
          requests: { table: { with: { duration: 'avg(request_ms)' } } },
        },
      };

      expect(await runWithView(view)).toEqual({
        tables: {
          requests: {
            scalars: {
              duration: { title: 'duration', expression: 'avg(request_ms)' },
            },
          },
          users: {
            scalars: { duration: { title: 'duration', expression: 'avg(login_ms)' } },
          },
        },
      });
    });
  });

  describe('where composition', () => {
    it('AND-merges an import-level WHERE into every table the import takes', async () => {
      const child = makeFrame('child', {
        tables: { a: { table: { where: 'a > 0' } }, b: { table: {} } },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['a', 'b'], where: 'tenant = 1' } },
        tables: {},
      };

      expect(await runWithView(view, makeResolver({ child }))).toEqual({
        tables: {
          a: { where: { sql: 'tenant = 1 AND a > 0' }, scalars: {} },
          b: { where: { sql: 'tenant = 1' }, scalars: {} },
        },
      });
    });

    it('AND-merges frame-import WHERE, imported table WHERE, and a derived table WHERE', async () => {
      const child = makeFrame('child', {
        tables: { t: { table: { where: 't_col > 0' } } },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['t'], where: 'frame_src = 1' } },
        tables: { u: { table: { from: 't', where: 'parent = 1' } } },
      };

      expect(await runWithView(view, makeResolver({ child }))).toEqual({
        tables: {
          t: { where: { sql: 'frame_src = 1 AND t_col > 0' }, scalars: {} },
          u: {
            table: 't',
            ancestors: ['t'],
            where: { sql: 'frame_src = 1 AND t_col > 0 AND parent = 1' },
            scalars: {},
          },
        },
      });
    });
  });

  describe('one entry per name', () => {
    /** The detail and pointer of the error compiling `view` raises. */
    async function rejection(view: ViewDefinition, resolver: FrameDocumentResolver) {
      const error = await new FrameViews(resolver, TEST_VIEW_DIALECT)
        .view(makeFrame('root', view))
        .catch((caught: unknown) => caught);
      return ViewResolutionError.is(error)
        ? { detail: error.detail, pointer: error.pointer }
        : error;
    }

    it('throws duplicate_table when two imports give one name, even through one declaration', async () => {
      const leaf = makeFrame('leaf', { tables: { t: { table: {} } } });
      const left = makeFrame('left', { imports: { leaf: { tables: ['t'] } }, tables: {} });
      const right = makeFrame('right', { imports: { leaf: { tables: ['t'] } }, tables: {} });

      expect(
        await rejection(
          { imports: { left: { tables: ['t'] }, right: { tables: ['t'] } }, tables: {} },
          makeResolver({ leaf, left, right }),
        ),
      ).toEqual({
        detail: {
          kind: 'duplicate_table',
          table: 't',
          paths: ['/view/imports/left', '/view/imports/right'],
        },
        pointer: '/view/imports/right',
      });
    });

    it('throws duplicate_table when a local table reuses a name an import gives', async () => {
      const child = makeFrame('child', { tables: { t: { table: { where: 't > 0' } } } });

      expect(
        await rejection(
          {
            imports: { child: { tables: ['t'] } },
            tables: { t: { table: { where: 't > 0' } } },
          },
          makeResolver({ child }),
        ),
      ).toEqual({
        detail: {
          kind: 'duplicate_table',
          table: 't',
          paths: ['/view/imports/child', '/view/tables/t'],
        },
        pointer: '/view/tables/t',
      });
    });

    it('takes no table an import does not list', async () => {
      const child = makeFrame('child', {
        tables: { a: { table: {} }, b: { table: { where: 'b > 0' } } },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['a'] } },
        tables: { u: { table: { from: 'b' } } },
      };

      // `b` is not in the view, so `u` reads the physical table `b`.
      expect(await runWithView(view, makeResolver({ child }))).toEqual({
        tables: { a: { scalars: {} }, u: { table: 'b', scalars: {} } },
      });
    });
  });

  describe('frame imports', () => {
    it('folds the import-level scalars into each imported table', async () => {
      const child = makeFrame('child', {
        tables: { t: { table: {} }, u: { table: {} } },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['t', 'u'], with: { count: 'count()' } } },
        tables: {},
      };

      expect(await runWithView(view, makeResolver({ child }))).toEqual({
        tables: {
          t: { scalars: { count: { title: 'count', expression: 'count()' } } },
          u: { scalars: { count: { title: 'count', expression: 'count()' } } },
        },
      });
    });

    it('detects cyclic frame references', async () => {
      const a = makeFrame('a', { imports: { b: { tables: [] } }, tables: {} });
      const b = makeFrame('b', { imports: { a: { tables: [] } }, tables: {} });
      const root = makeFrame('root', { imports: { a: { tables: [] } }, tables: {} });

      await expect(
        new FrameViews(makeResolver({ a, b }), TEST_VIEW_DIALECT).view(root),
      ).rejects.toMatchObject({
        constructor: ViewResolutionError,
        detail: { kind: 'failed_import', frame: 'a' },
        cause: {
          detail: { kind: 'failed_import', frame: 'b' },
          cause: { detail: { kind: 'cyclic_frame' } },
        },
      });
    });

    it('caches frame resolution: a frame reached via two paths resolves once', async () => {
      const leaf = makeFrame('leaf', { tables: { t: { table: {} } } });
      const left = makeFrame('left', { imports: { leaf: { tables: ['t'] } }, tables: {} });
      const right = makeFrame('right', { imports: { leaf: { tables: [] } }, tables: {} });
      const calls: string[] = [];
      const cachingResolver: FrameDocumentResolver = async (name) => {
        calls.push(name);
        return { leaf, left, right }[name]!;
      };
      const view: ViewDefinition = {
        imports: { left: { tables: ['t'] }, right: { tables: [] } },
        tables: {},
      };

      await new FrameViews(cachingResolver, TEST_VIEW_DIALECT).view(makeFrame('root', view));

      expect(calls.filter((name) => name === 'leaf')).toEqual(['leaf']);
    });

    it('produces no contribution when an imported frame has zero tables', async () => {
      const child = makeFrame('child', { tables: {} });
      const view: ViewDefinition = { imports: { child: { tables: [] } }, tables: {} };

      expect(await runWithView(view, makeResolver({ child }))).toEqual({ tables: {} });
    });

    it('honours the import `tables` filter to import only the named alias', async () => {
      const child = makeFrame('child', {
        tables: { a: { table: {} }, b: { table: {} } },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['b'] } },
        tables: {},
      };

      expect(await runWithView(view, makeResolver({ child }))).toEqual({
        tables: { b: { scalars: {} } },
      });
    });

    it('collapses a duplicate import into one entry with a multi-alias filter', async () => {
      const child = makeFrame('child', {
        tables: { a: { table: {} }, b: { table: {} }, c: { table: {} } },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['a', 'c'] } },
        tables: {},
      };

      expect(await runWithView(view, makeResolver({ child }))).toEqual({
        tables: { a: { scalars: {} }, c: { scalars: {} } },
      });
    });

    it('throws unknown_imported_table when the `tables` filter names an alias the frame does not export', async () => {
      const child = makeFrame('child', { tables: { a: { table: {} } } });
      const view: ViewDefinition = {
        imports: { child: { tables: ['b'] } },
        tables: {},
      };

      await expect(runWithView(view, makeResolver({ child }))).rejects.toMatchObject({
        constructor: ViewResolutionError,
        detail: { kind: 'unknown_imported_table', frame: 'child', table: 'b' },
      });
    });
  });

  describe('error pointers', () => {
    const base = makeFrame('base', { tables: { logs: { table: { from: 'otel_logs' } } } });
    const frames = makeResolver({
      base,
      child: makeFrame('child', {
        tables: {
          logs: { table: { from: 'otel_logs', with: { Sev: 'SeverityText' } } },
          keyed: {
            parameterized_table: {
              parameters: ['tenant'],
              table: { from: 'otel_logs', where: 'Tenant = tenant' },
            },
          },
        },
      }),
      broken: makeFrame('broken', {
        tables: { a: { table: { from: 'b' } }, b: { table: { from: 'a' } } },
      }),
      a: makeFrame('a', {
        imports: { base: { tables: ['logs'], where: "Tenant = 'a'" } },
        tables: {},
      }),
      b: makeFrame('b', {
        imports: { base: { tables: ['logs'], where: "Tenant = 'b'" } },
        tables: {},
      }),
      loop1: makeFrame('loop1', { imports: { loop2: { tables: [] } }, tables: {} }),
      loop2: makeFrame('loop2', { imports: { loop1: { tables: [] } }, tables: {} }),
    });

    /** The kind and pointer of the error compiling `view` raises. */
    async function located(view: ViewDefinition): Promise<[string, string | undefined]> {
      try {
        await new FrameViews(frames, TEST_VIEW_DIALECT).view(makeFrame('root', view));
      } catch (error) {
        if (ViewResolutionError.is(error)) {
          return [error.detail.kind, error.pointer];
        }
        throw error;
      }
      throw new Error('expected a resolution error');
    }

    it('locates each error at the entry, field, or scalar it applies to', async () => {
      const cases: Record<string, ViewDefinition> = {
        redefined_scalar: {
          imports: { child: { tables: ['logs'] } },
          tables: { errors: { table: { from: 'logs', with: { Sev: "'x'" } } } },
        },
        shadowed_column: {
          imports: { child: { tables: ['logs'] } },
          tables: { errors: { table: { from: 'logs', with: { SeverityText: "'x'" } } } },
        },
        unparsed_where: {
          imports: { child: { tables: ['logs'], where: 'SELECT (' } },
          tables: {},
        },
        unparsed_scalar: {
          imports: { child: { tables: ['logs'], with: { Bad: 'count(' } } },
          tables: {},
        },
        unknown_listed: { imports: { child: { tables: ['nope'] } }, tables: {} },
        abstract_entry: { imports: { child: { tables: { mine: { from: 'keyed' } } } }, tables: {} },
        unknown_parameter: {
          imports: {
            child: {
              tables: {
                mine: {
                  from: 'keyed',
                  params: { tenant: { literal: 'a' }, other: { literal: 'b' } },
                },
              },
            },
          },
          tables: {},
        },
        params_without_base: { tables: { t: { table: { params: { x: { literal: 'a' } } } } } },
        derivation_cycle: { tables: { a: { table: { from: 'b' } }, b: { table: { from: 'a' } } } },
        failed_import: { imports: { broken: { tables: [] } }, tables: {} },
        duplicate_imports: {
          imports: { a: { tables: ['logs'] }, b: { tables: ['logs'] } },
          tables: {},
        },
        local_duplicate: {
          imports: { child: { tables: ['logs'] } },
          tables: { logs: { table: { from: 'otel_logs' } } },
        },
        frame_cycle: { imports: { loop1: { tables: [] } }, tables: {} },
      };
      const results: Record<string, [string, string | undefined]> = {};
      for (const [name, view] of Object.entries(cases)) {
        results[name] = await located(view);
      }
      expect(results).toEqual({
        redefined_scalar: ['redefined_scalar', '/view/tables/errors/table/with/Sev'],
        shadowed_column: ['shadowed_column', '/view/tables/errors/table/with/SeverityText'],
        unparsed_where: ['unparsed_sql', '/view/imports/child/where'],
        unparsed_scalar: ['unparsed_sql', '/view/imports/child/with/Bad'],
        unknown_listed: ['unknown_imported_table', '/view/imports/child/tables/0'],
        abstract_entry: ['abstract_table', '/view/imports/child/tables/mine'],
        unknown_parameter: ['unknown_parameter', '/view/imports/child/tables/mine/params/other'],
        params_without_base: ['params_without_base', '/view/tables/t'],
        derivation_cycle: ['cyclic_derived_table', '/view/tables/a'],
        failed_import: ['failed_import', '/view/imports/broken'],
        duplicate_imports: ['duplicate_table', '/view/imports/b'],
        local_duplicate: ['duplicate_table', '/view/tables/logs'],
        frame_cycle: ['failed_import', '/view/imports/loop1'],
      });
    });

    it('locates an error in a text two documents author at each document’s own pointer', async () => {
      const imported = makeFrame('imported', {
        imports: { child: { tables: ['logs'], with: { Bad: 'count(' } } },
        tables: {},
      });
      const local = makeFrame('local', {
        tables: { t: { table: { from: 'otel_logs', with: { Other: 'count(' } } } },
      });
      const scalar = (
        document: MergedDocument<'frame_definition'>,
      ): QueryExpressionNode | undefined => {
        const { imports, tables } = document.definitionNode.view;
        const table = tables.get('t');
        const definition =
          imports.get('child')?.body.scalars?.definitions.get('Bad') ??
          (table instanceof ViewTableDefinitionNode
            ? table.body.scalars?.definitions.get('Other')
            : undefined);
        return definition !== undefined && 'expression' in definition
          ? definition.expression
          : undefined;
      };
      const [first, second] = [scalar(imported), scalar(local)];
      const pointers = await Promise.all(
        [imported, local].map(async (document) => {
          const error = await new FrameViews(frames, TEST_VIEW_DIALECT)
            .view(document)
            .catch((caught: unknown) => caught);
          return ViewResolutionError.is(error) ? [error.detail.kind, error.pointer] : error;
        }),
      );
      expect({
        shared:
          first?.kind === 'authored' &&
          second?.kind === 'authored' &&
          first.body.expression === second.body.expression,
        pointers,
      }).toEqual({
        shared: true,
        pointers: [
          ['unparsed_sql', '/view/imports/child/with/Bad'],
          ['unparsed_sql', '/view/tables/t/table/with/Other'],
        ],
      });
    });

    it("keeps the imported view's own error as the cause of a failed import", async () => {
      const error = await new FrameViews(frames, TEST_VIEW_DIALECT)
        .view(makeFrame('root', { imports: { broken: { tables: [] } }, tables: {} }))
        .catch((caught: unknown) => caught);
      expect(ViewResolutionError.is(error) && ViewResolutionError.is(error.cause)).toBe(true);
      expect(ViewResolutionError.is(error) && error.message).toMatch(
        /^Imported view "broken" does not build: Cyclic view table derivation/,
      );
    });
  });

  describe('route scope', () => {
    // The spec applies the route scope once to the merged view, so an imported
    // table and a table derived from it each receive one filter.
    it('filters an imported table and a table derived from it once each', async () => {
      const spans = makeFrame('spans', { tables: { spans: { table: {} } } });
      const runs = makeFrame('runs', {
        imports: { spans: { tables: ['spans'] } },
        tables: { runs: { table: { from: 'spans', where: 'IsRun' } } },
      });
      const root = makeFrame('root', {
        imports: { spans: { tables: ['spans'] }, runs: { tables: ['runs'] } },
        tables: {},
      });

      const compiled = await new FrameViews(makeResolver({ spans, runs }), TEST_VIEW_DIALECT).view(
        root,
      );
      const parameterized = compiled.parameterize(
        viewScope(testInterning.cached, {
          params: { InstanceId: { column: 'InstanceId' } },
          bindings: [],
          where: [
            q.cached.syntax.expression('has(mapValues(ResourceAttributes), {InstanceId:String})'),
          ],
        }),
      );
      const spec = rootSpec(parameterized.lower(), {}, testDialect);
      expect(
        Object.fromEntries(
          [...parameterized.relations.keys()].map((id) => [
            id,
            testDialect.render(spec.tables.get(id)!.where!),
          ]),
        ),
      ).toEqual({
        spans: {
          sql: 'InstanceId = {InstanceId:String} AND has(mapValues(ResourceAttributes), {InstanceId:String})',
        },
        runs: {
          sql: 'IsRun AND InstanceId = {InstanceId:String} AND has(mapValues(ResourceAttributes), {InstanceId:String})',
        },
      });
    });
  });

  describe('scalars that an inherited where reads', () => {
    const frameDetections = {
      table: {
        from: 'otel_logs',
        where: "ScopeName = 'workflows' AND FrameId = frame",
        with: { frame: { literal: '' } },
      },
    };

    function fragmentSQL(fragment: QueryFragment | undefined): string | undefined {
      return typeof fragment === 'object' ? fragment.sql : fragment;
    }

    /** The `where`, `frame` scalar, and ancestors of each compiled table. */
    async function frameScalars(view: ViewDefinition) {
      const { tables } = await runWithView(view);
      return Object.fromEntries(
        Object.entries(tables).map(([alias, table]) => [
          alias,
          {
            where: table.where,
            frame: fragmentSQL(table.scalars.frame?.expression),
            ancestors: table.ancestors,
          },
        ]),
      );
    }

    it('throws redefined_scalar when a derived table redefines the scalar', async () => {
      await expect(
        runWithView({
          tables: {
            frame_detections: frameDetections,
            detections: {
              table: { from: 'frame_detections', with: { frame: { literal: '@clickhouse' } } },
            },
          },
        }),
      ).rejects.toMatchObject({
        constructor: ViewResolutionError,
        detail: { kind: 'redefined_scalar', table: 'detections', name: 'frame' },
      });
    });

    it('keeps the default in a derived table that does not redefine it', async () => {
      const scalars = await frameScalars({
        tables: {
          frame_detections: frameDetections,
          all_detections: { table: { from: 'frame_detections', where: 'IsAlert' } },
        },
      });
      expect(scalars.all_detections).toEqual({
        where: { sql: "ScopeName = 'workflows' AND FrameId = frame AND IsAlert" },
        frame: "''",
        ancestors: ['frame_detections'],
      });
    });
  });

  describe('disable_auto_scope', () => {
    it('leaves the binding unflagged by default', async () => {
      const view = await new FrameViews(noopResolver, TEST_VIEW_DIALECT).view(
        makeFrame('root', { tables: { t: { table: {} } } }),
      );
      expect(view.relations.get('t')?.disableAutoScope).toBe(false);
    });

    it('flags a table source that opts out', async () => {
      const view = await new FrameViews(noopResolver, TEST_VIEW_DIALECT).view(
        makeFrame('root', { tables: { t: { table: { disable_auto_scope: true } } } }),
      );
      expect(view.relations.get('t')?.disableAutoScope).toBe(true);
    });

    it('does not flag an imported table when the import does not opt out', async () => {
      const child = makeFrame('child', { tables: { ct: { table: {} } } });
      const view = await new FrameViews(makeResolver({ child }), TEST_VIEW_DIALECT).view(
        makeFrame('root', { imports: { child: { tables: ['ct'] } }, tables: {} }),
      );
      expect(view.relations.get('ct')?.disableAutoScope).toBe(false);
    });

    it('propagates the opt-out from a parent table to the tables derived from it', async () => {
      const view = await new FrameViews(noopResolver, TEST_VIEW_DIALECT).view(
        makeFrame('root', {
          tables: {
            logs: { table: { from: 'otel_logs', disable_auto_scope: true } },
            events: { table: { from: 'logs' } },
          },
        }),
      );
      expect(view.relations.get('events')?.disableAutoScope).toBe(true);
    });
  });

  describe('derived tables', () => {
    it('flattens an alias whose table names a sibling onto the physical root', async () => {
      const view: ViewDefinition = {
        tables: {
          logs: {
            table: {
              from: 'otel_logs',
              timestamp: 'Timestamp',
              where: "ServiceName = 'claude-code'",
              with: { SessionId: "LogAttributes['session.id']" },
            },
          },
          events: {
            table: {
              from: 'logs',
              where: "ScopeName = 'events'",
              with: { EventName: "LogAttributes['event.name']" },
            },
          },
        },
      };

      expect(await runWithView(view)).toEqual({
        tables: {
          events: {
            table: 'otel_logs',
            ancestors: ['logs'],
            where: { sql: "ServiceName = 'claude-code' AND ScopeName = 'events'" },
            timestamp: 'Timestamp',
            scalars: {
              EventName: { title: 'EventName', expression: "LogAttributes['event.name']" },
              SessionId: { title: 'SessionId', expression: "LogAttributes['session.id']" },
            },
          },
          logs: {
            table: 'otel_logs',
            where: { sql: "ServiceName = 'claude-code'" },
            timestamp: 'Timestamp',
            scalars: {
              SessionId: { title: 'SessionId', expression: "LogAttributes['session.id']" },
            },
          },
        },
      });
    });

    it('flattens a multi-level chain, accumulating every ancestor WHERE', async () => {
      const view: ViewDefinition = {
        tables: {
          logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } },
          events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
          api_requests: { table: { from: 'events', where: "EventName = 'api_request'" } },
        },
      };

      const compiled = await runWithView(view);
      expect(compiled.tables.api_requests).toEqual({
        table: 'otel_logs',
        ancestors: ['events', 'logs'],
        where: { sql: "ScopeName = 'events' AND EventName = 'api_request'" },
        timestamp: 'Timestamp',
        scalars: {},
      });
    });

    it('derives from an alias contributed by a frame import', async () => {
      const child = makeFrame('child', {
        tables: {
          logs: { table: { from: 'otel_logs', timestamp: 'Timestamp', with: { Body: 'Body' } } },
        },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['logs'] } },
        tables: { events: { table: { from: 'logs', where: "ScopeName = 'events'" } } },
      };

      const compiled = await runWithView(view, makeResolver({ child }));
      expect(compiled.tables.events).toEqual({
        table: 'otel_logs',
        ancestors: ['logs'],
        where: { sql: "ScopeName = 'events'" },
        timestamp: 'Timestamp',
        scalars: { Body: { title: 'Body', expression: 'Body' } },
      });
    });

    it('exposes a filtered import as a complete table, without its parent', async () => {
      // The import's `tables` filter selects from *resolved* aliases, so
      // `events` keeps the scoping and vocabulary it inherited from `logs`
      // while `logs` itself stays unexposed.
      const child = makeFrame('child', {
        tables: {
          logs: {
            table: {
              from: 'otel_logs',
              timestamp: 'Timestamp',
              where: "ServiceName = 'claude-code'",
              with: { SessionId: "LogAttributes['session.id']" },
            },
          },
          events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
        },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['events'] } },
        tables: {},
      };

      expect(await runWithView(view, makeResolver({ child }))).toEqual({
        tables: {
          events: {
            table: 'otel_logs',
            where: { sql: "ServiceName = 'claude-code' AND ScopeName = 'events'" },
            timestamp: 'Timestamp',
            scalars: {
              SessionId: { title: 'SessionId', expression: "LogAttributes['session.id']" },
            },
          },
        },
      });
    });

    it('does not let a local alias recapture an imported derivation', async () => {
      // `events` resolved against the child's `logs` before being spliced, so
      // the importer's same-named alias is an unrelated sibling, not its parent.
      const child = makeFrame('child', {
        tables: {
          logs: { table: { from: 'otel_logs', where: "ServiceName = 'claude-code'" } },
          events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
        },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['events'] } },
        tables: { logs: { table: { from: 'otel_logs', where: "ServiceName = 'other-app'" } } },
      };

      const compiled = await runWithView(view, makeResolver({ child }));
      expect(compiled.tables.events?.where).toEqual({
        sql: "ServiceName = 'claude-code' AND ScopeName = 'events'",
      });
      expect(compiled.tables.logs?.where).toEqual({ sql: "ServiceName = 'other-app'" });
    });

    it('does not re-apply an import-level WHERE both sources inherit', async () => {
      const child = makeFrame('child', {
        tables: {
          logs: { table: { from: 'otel_logs', where: "ServiceName = 'claude-code'" } },
          events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
        },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['logs', 'events'], where: 'tenant = 1' } },
        tables: {},
      };

      const compiled = await runWithView(view, makeResolver({ child }));
      expect(compiled.tables.events?.where).toEqual({
        sql: "tenant = 1 AND ServiceName = 'claude-code' AND ScopeName = 'events'",
      });
    });

    it('keeps sibling derivations of one parent independent', async () => {
      const view: ViewDefinition = {
        tables: {
          logs: { table: { from: 'otel_logs' } },
          a: { table: { from: 'logs', where: 'a = 1' } },
          b: { table: { from: 'logs', where: 'b = 1' } },
        },
      };

      const compiled = await runWithView(view);
      expect(compiled.tables.a?.where).toEqual({ sql: 'a = 1' });
      expect(compiled.tables.b?.where).toEqual({ sql: 'b = 1' });
    });

    it('treats a table name that matches no sibling alias as physical', async () => {
      const view: ViewDefinition = {
        tables: {
          host_metrics: { table: { from: 'otel_metrics_sum', where: "ServiceName = 'host'" } },
        },
      };

      expect(await runWithView(view)).toEqual({
        tables: {
          host_metrics: {
            table: 'otel_metrics_sum',
            where: { sql: "ServiceName = 'host'" },
            scalars: {},
          },
        },
      });
    });

    it('treats a defaulted alias as physical, not as deriving from itself', async () => {
      expect(await runWithView({ tables: { otel_logs: { table: { where: 'x = 1' } } } })).toEqual({
        tables: {
          otel_logs: { where: { sql: 'x = 1' }, scalars: {} },
        },
      });
    });

    // Flattening rewrites a derived binding's `table` to the physical root, so
    // the sibling-CTE capture guard can no longer see a derivation. It still
    // fires on the residual shape it exists for: a *root* alias literally named
    // after its own physical table, which ClickHouse resolves inside the
    // derived alias's FROM — re-applying the parent's WHERE and projection on
    // top of the ones flattening already folded in.
    it('leaves the alias-capture guard inert for a derived view', async () => {
      const view = await new FrameViews(noopResolver, TEST_VIEW_DIALECT).view(
        makeFrame('root', {
          tables: {
            logs: { table: { from: 'otel_logs', where: "ServiceName = 'claude-code'" } },
            events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
          },
        }),
      );

      expect(detectAliasCaptureHazards(view)).toEqual([]);
    });

    it('still reports a capture hazard when the parent alias IS its physical table', async () => {
      const view = await new FrameViews(noopResolver, TEST_VIEW_DIALECT).view(
        makeFrame('root', {
          tables: {
            otel_logs: { table: { where: "ServiceName = 'claude-code'" } },
            events: { table: { from: 'otel_logs', where: "ScopeName = 'events'" } },
          },
        }),
      );

      expect(detectAliasCaptureHazards(view)).toEqual([
        { renamingAlias: 'events', physicalTable: 'otel_logs' },
      ]);
    });

    it('fails an imported view that takes one name from two imports, even when the importer lists another table', async () => {
      const base = makeFrame('base', { tables: { logs: { table: { from: 'otel_logs' } } } });
      const a = makeFrame('a', { imports: { base: { tables: ['logs'] } }, tables: {} });
      const b = makeFrame('b', { imports: { base: { tables: ['logs'] } }, tables: {} });
      const mid = makeFrame('mid', {
        imports: { a: { tables: ['logs'] }, b: { tables: ['logs'] } },
        tables: { events: { table: { from: 'logs', where: "ScopeName = 'events'" } } },
      });
      const view: ViewDefinition = { imports: { mid: { tables: ['events'] } }, tables: {} };

      await expect(runWithView(view, makeResolver({ base, a, b, mid }))).rejects.toMatchObject({
        constructor: ViewResolutionError,
        detail: { kind: 'failed_import', frame: 'mid' },
        cause: { detail: { kind: 'duplicate_table', table: 'logs' } },
      });
    });

    it('drops lineage naming an alias the merged view resolves to something else', async () => {
      // The importer's `logs` is unrelated to the one `events` derived from, so
      // no substitution may be claimed between them.
      const child = makeFrame('child', {
        tables: {
          logs: { table: { from: 'otel_logs', where: "ServiceName = 'claude-code'" } },
          events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
        },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['events'] } },
        tables: { logs: { table: { from: 'otel_traces' } } },
      };

      const compiled = await new FrameViews(makeResolver({ child }), TEST_VIEW_DIALECT).view(
        makeFrame('root', view),
      );
      expect(compiled.ancestors.get('events')).toBeUndefined();
    });

    it('keeps lineage that survives a partially exposed import', async () => {
      // `events` is hidden, but `logs` is still a provable ancestor of `api`.
      const child = makeFrame('child', {
        tables: {
          logs: { table: { from: 'otel_logs', where: "ServiceName = 'claude-code'" } },
          events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
          api: { table: { from: 'events', where: "EventName = 'api_request'" } },
        },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['logs', 'api'] } },
        tables: {},
      };

      const compiled = await new FrameViews(makeResolver({ child }), TEST_VIEW_DIALECT).view(
        makeFrame('root', view),
      );
      expect(compiled.ancestors.get('api')).toEqual(['logs']);
    });

    it('drops lineage that would make the graph cyclic', async () => {
      const child = makeFrame('child', {
        tables: {
          logs: { table: { from: 'otel_logs', where: "ServiceName = 'claude-code'" } },
          events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
        },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['events'] } },
        tables: { logs: { table: { from: 'events', where: 'z = 1' } } },
      };

      const compiled = await new FrameViews(makeResolver({ child }), TEST_VIEW_DIALECT).view(
        makeFrame('root', view),
      );
      // `logs` genuinely refines `events`; `events` cannot also refine `logs`.
      expect(compiled.ancestors.get('logs')).toEqual(['events']);
      expect(compiled.ancestors.get('events')).toBeUndefined();
    });

    it('does not fold an importer predicate into an already-resolved import', async () => {
      const child = makeFrame('child', {
        tables: {
          logs: { table: { from: 'otel_logs', where: "ServiceName = 'claude-code'" } },
          events: { table: { from: 'logs', where: "ScopeName = 'events'" } },
        },
      });
      const view: ViewDefinition = {
        imports: { child: { tables: ['events'] } },
        tables: { otel_logs: { table: { where: 'Tenant = 9' } } },
      };

      const compiled = await runWithView(view, makeResolver({ child }));
      expect(compiled.tables.events?.where).toEqual({
        sql: "ServiceName = 'claude-code' AND ScopeName = 'events'",
      });
    });

    it('rejects a derivation cycle', async () => {
      const view: ViewDefinition = {
        tables: { a: { table: { from: 'b' } }, b: { table: { from: 'a' } } },
      };

      await expect(runWithView(view)).rejects.toThrow(ViewResolutionError);
      await expect(runWithView(view)).rejects.toThrow(/Cyclic view table derivation/);
    });
  });
  describe('tagged from', () => {
    const join = partEventsJoin;

    it('reads a physical root with its relation and starts no lineage', async () => {
      const view: ViewDefinition = {
        tables: {
          part_events: {
            table: {
              from: join('system.part_log'),
              timestamp: 'event_time',
              with: { ActiveParts: 'active_parts' },
            },
          },
        },
      };
      expect(await runWithView(view)).toEqual({
        tables: {
          part_events: {
            table: 'system.part_log',
            relation: join('system.part_log'),
            timestamp: 'event_time',
            scalars: { ActiveParts: { title: 'ActiveParts', expression: 'active_parts' } },
          },
        },
      });
    });

    it('derives from a sibling alias at the root, inheriting its scoping with the physical table in place', async () => {
      const view: ViewDefinition = {
        tables: {
          part_events: {
            table: {
              from: 'system.part_log',
              timestamp: 'event_time',
              where: 'error = 0',
              with: { Database: 'database' },
            },
          },
          backlog: {
            table: { from: join('part_events'), with: { ActiveParts: 'active_parts' } },
          },
        },
      };
      expect((await runWithView(view)).tables.backlog).toEqual({
        table: 'system.part_log',
        relation: join('system.part_log'),
        where: { sql: 'error = 0' },
        timestamp: 'event_time',
        scalars: {
          ActiveParts: { title: 'ActiveParts', expression: 'active_parts' },
          Database: { title: 'Database', expression: 'database' },
        },
      });
    });

    it('lets a plain alias derive from a structured one, inheriting the relation with lineage', async () => {
      const view: ViewDefinition = {
        tables: {
          backlog: { table: { from: join('system.part_log'), timestamp: 'event_time' } },
          merges: { table: { from: 'backlog', where: "event_type = 'MergeParts'" } },
        },
      };
      expect((await runWithView(view)).tables.merges).toEqual({
        table: 'system.part_log',
        relation: join('system.part_log'),
        ancestors: ['backlog'],
        where: { sql: "event_type = 'MergeParts'" },
        timestamp: 'event_time',
        scalars: {},
      });
    });

    it('nests the parent relation at the root of a structured child', async () => {
      const view: ViewDefinition = {
        tables: {
          backlog: { table: { from: join('system.part_log'), timestamp: 'event_time' } },
          settings: {
            table: {
              from: {
                query: {
                  from: 'backlog',
                  inner_join: { from: 'system.tables', as: 't', using: ['database', 'table'] },
                },
              },
            },
          },
        },
      };
      expect((await runWithView(view)).tables.settings).toEqual({
        table: 'system.part_log',
        relation: {
          query: {
            from: join('system.part_log'),
            inner_join: { from: 'system.tables', as: 't', using: ['database', 'table'] },
          },
        },
        timestamp: 'event_time',
        scalars: {},
      });
    });

    it('uses the table function as the view table root', async () => {
      const view: ViewDefinition = {
        tables: {
          numbers: {
            table: {
              from: { query: { from: { table_function: { name: 'numbers', arguments: ['10'] } } } },
            },
          },
        },
      };
      expect(await runWithView(view)).toEqual({
        tables: {
          numbers: {
            relation: {
              query: { from: { table_function: { name: 'numbers', arguments: ['10'] } } },
            },
            scalars: {},
          },
        },
      });
    });

    it('reads a table function from as a query level over the call', async () => {
      const call = { table_function: { name: 'merge', arguments: ["'system'", "'^query_log$'"] } };
      const view: ViewDefinition = {
        tables: {
          text: { table: { from: "merge('system', '^query_log$')", timestamp: 'event_time' } },
          structured: { table: { from: call } },
          nested: { table: { from: { query: { from: 'numbers(10)', where: 'number > 1' } } } },
        },
      };
      expect(await runWithView(view)).toEqual({
        tables: {
          text: {
            relation: { query: { from: "merge('system', '^query_log$')" } },
            timestamp: 'event_time',
            scalars: {},
          },
          structured: { relation: { query: { from: call } }, scalars: {} },
          nested: {
            relation: { query: { from: 'numbers(10)', where: 'number > 1' } },
            scalars: {},
          },
        },
      });
    });

    it('reads a sibling alias that is not a SQL identifier as a derivation', async () => {
      const view: ViewDefinition = {
        tables: {
          'raw-events': { table: { from: 'otel_logs' } },
          events: { table: { from: 'raw-events' } },
        },
      };
      expect((await runWithView(view)).tables).toMatchObject({
        events: { table: 'otel_logs', ancestors: ['raw-events'] },
      });
    });

    it('refuses a root alias whose rows the query projects', async () => {
      const view: ViewDefinition = {
        tables: {
          parts: { table: { from: 'system.parts' } },
          per_table: {
            table: { from: { query: { ...activePartsLevel, from: 'parts' } } },
          },
        },
      };
      await expect(runWithView(view)).rejects.toThrow(
        new ViewResolutionError({
          kind: 'alias_in_tagged_from',
          alias: 'per_table',
          target: 'parts',
          position: 'root',
        }),
      );
    });

    it('refuses a sibling alias in a join target', async () => {
      const view: ViewDefinition = {
        tables: {
          parts: { table: { from: 'system.parts' } },
          backlog: {
            table: {
              from: {
                query: {
                  from: 'system.part_log',
                  left_join: { from: 'parts', using: ['database', 'table'] },
                },
              },
            },
          },
        },
      };
      await expect(runWithView(view)).rejects.toThrow(
        new ViewResolutionError({
          kind: 'alias_in_tagged_from',
          alias: 'backlog',
          target: 'parts',
          position: 'join',
        }),
      );
    });

    it('refuses a sibling alias in the definition of a CTE named after the alias', async () => {
      const view: ViewDefinition = {
        tables: {
          parts: { table: { from: 'system.parts' } },
          active: {
            table: {
              from: {
                query: {
                  with: { parts: { cte: { query: { from: 'parts', where: 'active' } } } },
                  from: 'system.tables',
                  left_join: { from: 'parts', using: ['database', 'table'] },
                },
              },
            },
          },
        },
      };
      await expect(runWithView(view)).rejects.toThrow(
        new ViewResolutionError({
          kind: 'alias_in_tagged_from',
          alias: 'active',
          target: 'parts',
          position: 'join',
        }),
      );
    });

    it('reads the CTE at a root that names a CTE of the level and a sibling alias', async () => {
      const level: ViewTaggedQuery = {
        query: {
          with: {
            parts: { cte: { query: { from: 'system.detached_parts', where: "disk != ''" } } },
          },
          from: 'parts',
        },
      };
      const view: ViewDefinition = {
        tables: {
          parts: { table: { from: 'system.parts', where: 'active' } },
          detached: { table: { from: level } },
        },
      };
      expect((await runWithView(view)).tables.detached).toEqual({ relation: level, scalars: {} });
    });
  });

  describe('derived timeseries shapes', () => {
    const base: ViewDefinition['tables'] = {
      metrics: {
        timeseries: {
          from: 'otel_metrics_sum',
          timestamp: 'TimeUnix',
          identity: ['ServiceName', 'ResourceAttributes', 'MetricName', 'Attributes'],
          accumulation_start: 'StartTimeUnix',
          with: { HostName: "ResourceAttributes['host.name']" },
        },
      },
    };

    it('inherits the whole shape when an extending timeseries restates none of it', async () => {
      const view: ViewDefinition = {
        tables: {
          ...base,
          jvm: { timeseries: { from: { extend: 'metrics' }, where: "MetricName LIKE 'jvm.%'" } },
        },
      };
      const { jvm } = (await runWithView(view)).tables;
      expect(jvm).toMatchObject({
        table: 'otel_metrics_sum',
        timestamp: 'TimeUnix',
        timeseries: {
          identity: ['ServiceName', 'ResourceAttributes', 'MetricName', 'Attributes'],
          accumulation_start: 'StartTimeUnix',
        },
      });
    });

    it('replaces only the field an extending timeseries restates', async () => {
      // The pack case: narrow an imported stream's `identity` to the host,
      // without restating the timestamp and start that the pack above owns.
      const view: ViewDefinition = {
        tables: {
          ...base,
          host_metrics: {
            timeseries: {
              from: { extend: 'metrics' },
              identity: ['ServiceName', 'HostName', 'MetricName', 'Attributes'],
            },
          },
        },
      };
      const { host_metrics: derived } = (await runWithView(view)).tables;
      expect(derived).toMatchObject({
        timestamp: 'TimeUnix',
        timeseries: {
          identity: ['ServiceName', 'HostName', 'MetricName', 'Attributes'],
          accumulation_start: 'StartTimeUnix',
        },
      });
      // The scalar the narrowed identity names comes down the chain too.
      expect(Object.keys(derived.scalars)).toContain('HostName');
    });

    it('overrides an inherited timestamp when the extending table states one', async () => {
      const view: ViewDefinition = {
        tables: {
          ...base,
          started: { timeseries: { from: { extend: 'metrics' }, timestamp: 'StartTimeUnix' } },
        },
      };
      expect((await runWithView(view)).tables.started).toMatchObject({
        timestamp: 'StartTimeUnix',
        timeseries: {
          identity: ['ServiceName', 'ResourceAttributes', 'MetricName', 'Attributes'],
          accumulation_start: 'StartTimeUnix',
        },
      });
    });

    it('narrows an imported alias by extending it under a new name', async () => {
      const child = makeFrame('child', { tables: base });
      const view: ViewDefinition = {
        imports: { '@frames/child.frame.json': { tables: ['metrics'] } },
        tables: {
          host_metrics: {
            timeseries: { from: { extend: 'metrics' }, identity: ['ServiceName', 'HostName'] },
          },
        },
      };
      const tables = (await runWithView(view, makeResolver({ '@frames/child.frame.json': child })))
        .tables;
      expect(tables.host_metrics).toMatchObject({
        table: 'otel_metrics_sum',
        ancestors: ['metrics'],
        timestamp: 'TimeUnix',
        timeseries: { identity: ['ServiceName', 'HostName'], accumulation_start: 'StartTimeUnix' },
      });
      // The imported alias keeps its own shape — this extends, it does not override.
      expect(tables.metrics).toMatchObject({
        timeseries: {
          identity: ['ServiceName', 'ResourceAttributes', 'MetricName', 'Attributes'],
        },
      });
    });

    it('states its own shape over a table name, inheriting nothing', async () => {
      // A bare `from` reads the alias's rows but declares a series from scratch,
      // so the parent's `accumulation_start` is not carried along with it.
      const view: ViewDefinition = {
        tables: {
          ...base,
          restated: {
            timeseries: { from: 'metrics', timestamp: 'TimeUnix', identity: ['ServiceName'] },
          },
        },
      };
      expect((await runWithView(view)).tables.restated).toMatchObject({
        table: 'otel_metrics_sum',
        timestamp: 'TimeUnix',
        timeseries: { identity: ['ServiceName'] },
      });
      expect(
        (await runWithView(view)).tables.restated.timeseries?.accumulation_start,
      ).toBeUndefined();
    });

    it('rejects an extend naming an alias the view does not define', async () => {
      const view: ViewDefinition = {
        tables: { ...base, oops: { timeseries: { from: { extend: 'metrcs' } } } },
      };
      await expect(runWithView(view)).rejects.toThrow(
        /Timeseries table "oops" extends "metrcs", which this view does not define/,
      );
    });

    it('rejects extending a plain table, which has no shape to inherit', async () => {
      const view: ViewDefinition = {
        tables: {
          rows: { table: { from: 'otel_metrics_sum', timestamp: 'TimeUnix' } },
          samples: { timeseries: { from: { extend: 'rows' } } },
        },
      };
      await expect(runWithView(view)).rejects.toThrow(
        /Timeseries table "samples" resolves no identity/,
      );
    });

    it('lets a plain table derived from a timeseries keep the sample shape', async () => {
      const view: ViewDefinition = {
        tables: { ...base, jvm: { table: { from: 'metrics', where: "MetricName LIKE 'jvm.%'" } } },
      };
      const { jvm } = (await runWithView(view)).tables;
      expect(jvm.timeseries).toEqual({
        identity: ['ServiceName', 'ResourceAttributes', 'MetricName', 'Attributes'],
        accumulation_start: 'StartTimeUnix',
      });
    });
  });
});
