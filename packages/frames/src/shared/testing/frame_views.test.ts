import { describe, expect, it } from 'vitest';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import { makeResolver } from '../document/frame_document_resolver.ts';
import { viewRelation } from '../db/lower_view_relation.ts';
import { resourceTableSource } from '../db/resources/resource_table_source.ts';
import { ParameterizedViewRelationNode } from '../view/model/parameterized_view_node.ts';
import { UNSCOPED } from '../view/model/view_scope.ts';
import type { ViewRelationNode } from '../view/model/view_relation_node.ts';
import { ViewResolutionError } from '../view/resolve/view_resolution_error.ts';
import { TEST_VIEW_DIALECT } from './test_view_dialect.ts';
import { documentFromDefinition } from './document_from_definition.ts';
import { partEventsJoin } from './view_fixtures.ts';
import { predicateText } from './predicate_text.ts';
import { FrameViews } from './frame_views.ts';

function frame(name: string, view: ViewDefinition) {
  return documentFromDefinition(
    frameDocumentKind,
    { view },
    { path: `@frames/${name}.frame.json` },
  );
}

function sql(predicates: readonly QueryExpressionNode[]): string[] {
  return predicates.map(predicateText);
}

/** The tables of `logs`. */
const LOGS = ['logs', 'errors'];

const logs = frame('logs', {
  tables: {
    logs: {
      table: { from: 'otel_logs', where: "ScopeName != ''", with: { Service: 'ServiceName' } },
    },
    errors: { table: { from: 'logs', where: "SeverityText = 'ERROR'" } },
  },
});

describe('FrameViews', () => {
  it('builds a frame view once and bases each importer’s own tables on its tables', async () => {
    const views = new FrameViews(makeResolver(new Map([['logs', logs]])), TEST_VIEW_DIALECT);
    const imported = await views.frame('logs');
    const documents = [
      frame('a', { imports: { logs: { tables: LOGS } }, tables: {} }),
      frame('b', { imports: { logs: { tables: LOGS } }, tables: {} }),
    ];
    const importers = await Promise.all(documents.map((document) => views.view(document)));
    const errors = imported.relations.get('errors')!;
    expect({
      sameView: (await views.frame('logs')) === imported,
      imports: importers.map((view) => view.imports.get('logs') === imported),
      definition: imported.body.definition === logs.definitionNode.view,
      tables: importers.map((view, index) => {
        const table = view.relations.get('errors')!;
        return {
          own: table !== errors,
          base: table.base === errors,
          document: table.document === documents[index],
        };
      }),
    }).toEqual({
      sameView: true,
      imports: [true, true],
      definition: true,
      tables: [
        { own: true, base: true, document: true },
        { own: true, base: true, document: true },
      ],
    });
  });

  it('gives an import that adds nothing its own table, sharing every fact of its base', async () => {
    const parts = frame('parts', {
      tables: {
        part_events: {
          timeseries: {
            from: partEventsJoin('system.part_log'),
            timestamp: 'event_time',
            identity: ['table'],
            where: "database != 'system'",
            with: { ActiveParts: 'active_parts' },
          },
        },
      },
    });
    const views = new FrameViews(makeResolver(new Map([['parts', parts]])), TEST_VIEW_DIALECT);
    const declared = (await views.frame('parts')).relations.get('part_events')!;
    const importer = frame('importer', {
      imports: { parts: { tables: ['part_events'] } },
      tables: {},
    });
    const imported = (await views.view(importer)).relations.get('part_events')!;
    const source = (table: ViewRelationNode) =>
      resourceTableSource(ParameterizedViewRelationNode.over(table.name, table, UNSCOPED));
    expect({
      kind: imported.originKind,
      base: imported.base === declared,
      documents: [imported.document === importer, declared.document === parts],
      where: imported.where === declared.where,
      predicate: imported.predicate !== undefined && imported.predicate === declared.predicate,
      scalars: imported.scalars === declared.scalars,
      timeseries: imported.timeseries !== undefined && imported.timeseries === declared.timeseries,
      lineage: imported.lineage === declared.lineage,
      relation:
        viewRelation(imported) !== undefined && viewRelation(imported) === viewRelation(declared),
      source: source(imported) === source(declared),
    }).toEqual({
      kind: 'import',
      base: true,
      documents: [true, true],
      where: true,
      predicate: true,
      scalars: true,
      timeseries: true,
      lineage: true,
      relation: true,
      source: true,
    });
  });

  it("shares each table's scalars and proves ancestors through an import", async () => {
    const views = new FrameViews(makeResolver(new Map([['logs', logs]])), TEST_VIEW_DIALECT);
    const imported = await views.frame('logs');
    const importer = await views.view(
      frame('a', { imports: { logs: { tables: LOGS } }, tables: {} }),
    );
    expect({
      scalars:
        importer.relations.get('errors')!.scalars === imported.relations.get('errors')!.scalars,
      ancestors: Object.fromEntries(importer.ancestors),
    }).toEqual({ scalars: true, ancestors: { errors: ['logs'] } });
  });

  it('builds a view per resolution of its imports', async () => {
    const root = frame('root', { imports: { logs: { tables: ['logs'] } }, tables: {} });
    const other = frame('logs', { tables: { logs: { table: { from: 'other_logs' } } } });
    const shared = await new FrameViews(
      makeResolver(new Map([['logs', logs]])),
      TEST_VIEW_DIALECT,
    ).view(root);
    const local = await new FrameViews(
      makeResolver(new Map([['logs', other]])),
      TEST_VIEW_DIALECT,
    ).view(root);
    expect({
      distinct: shared !== local,
      shared: shared.relations.get('logs')?.table,
      local: local.relations.get('logs')?.table,
    }).toEqual({ distinct: true, shared: 'otel_logs', local: 'other_logs' });
  });

  it('rejects frames that import each other while both imports are in flight', async () => {
    const a = frame('a', { imports: { b: { tables: [] } }, tables: {} });
    const b = frame('b', { imports: { a: { tables: [] } }, tables: {} });
    const root = frame('root', { imports: { a: { tables: [] }, b: { tables: [] } }, tables: {} });
    await expect(
      new FrameViews(
        makeResolver(
          new Map([
            ['a', a],
            ['b', b],
          ]),
        ),
        TEST_VIEW_DIALECT,
      ).view(root),
    ).rejects.toMatchObject({
      constructor: ViewResolutionError,
      detail: { kind: 'failed_import' },
      cause: { detail: { kind: 'cyclic_frame' } },
    });
  }, 2_000);

  it('refines imported tables with the import and keeps their scalar bindings', async () => {
    const views = new FrameViews(makeResolver(new Map([['logs', logs]])), TEST_VIEW_DIALECT);
    const imported = (await views.frame('logs')).relations.get('errors')!;
    const refined = (
      await views.view(
        frame('root', { imports: { logs: { tables: LOGS, where: "Env = 'prod'" } }, tables: {} }),
      )
    ).relations.get('errors')!;
    expect({
      where: sql(refined.where),
      scalars: refined.scalars === imported.scalars,
      base: refined.base === imported,
      kind: refined.originKind,
      predicate: refined.where[1] === imported.where[0],
    }).toEqual({
      where: ["Env = 'prod'", "ScopeName != ''", "SeverityText = 'ERROR'"],
      scalars: true,
      base: true,
      kind: 'import',
      predicate: true,
    });
  });

  it('shares one import-level scalar binding across the tables the import takes', async () => {
    const view = await new FrameViews(
      makeResolver(new Map([['logs', logs]])),
      TEST_VIEW_DIALECT,
    ).view(
      frame('root', {
        imports: { logs: { tables: LOGS, with: { Env: "ResourceAttributes['env']" } } },
        tables: {},
      }),
    );
    const binding = view.relations.get('logs')?.scalars.get('Env');
    expect({
      defined: binding !== undefined,
      shared: binding === view.relations.get('errors')?.scalars.get('Env'),
    }).toEqual({ defined: true, shared: true });
  });

  it('classes a table by the series shape it resolves to', async () => {
    const view = await new FrameViews(makeResolver(new Map()), TEST_VIEW_DIALECT).view(
      frame('metrics', {
        tables: {
          gauge: {
            timeseries: {
              from: 'otel_metrics_gauge',
              timestamp: 'TimeUnix',
              identity: ['Attributes'],
            },
          },
          cpu: { table: { from: 'gauge', where: "MetricName = 'cpu'" } },
          spans: { table: { from: 'otel_traces' } },
        },
      }),
    );
    expect(
      Object.fromEntries(
        [...view.relations].map(([name, table]) => [
          name,
          table.timeseries === undefined ? 'plain' : 'timeseries',
        ]),
      ),
    ).toEqual({ gauge: 'timeseries', cpu: 'timeseries', spans: 'plain' });
  });

  it('keeps each entry on its own table and reads the chain through the base', async () => {
    const view = await new FrameViews(makeResolver(new Map()), TEST_VIEW_DIALECT).view(logs);
    const base = view.relations.get('logs')!;
    const derived = view.relations.get('errors')!;
    expect({
      kinds: [base.originKind, derived.originKind],
      base: derived.base === base,
      table: derived.table,
      own: sql(derived.entry.where),
      chain: sql(derived.where),
      shared: derived.where[0] === base.where[0],
      scalars: derived.scalars === base.scalars,
      lineage: derived.lineage,
    }).toEqual({
      kinds: ['declaration', 'derivation'],
      base: true,
      table: 'otel_logs',
      own: ["SeverityText = 'ERROR'"],
      chain: ["ScopeName != ''", "SeverityText = 'ERROR'"],
      shared: true,
      scalars: true,
      lineage: ['logs'],
    });
  });

  it('bases a re-exported table on the importer’s table, which it bases on the declaration', async () => {
    const a = frame('a', { imports: { logs: { tables: LOGS } }, tables: {} });
    const views = new FrameViews(
      makeResolver(
        new Map([
          ['logs', logs],
          ['a', a],
        ]),
      ),
      TEST_VIEW_DIALECT,
    );
    const declared = (await views.frame('logs')).relations.get('errors')!;
    const root = frame('root', { imports: { a: { tables: LOGS } }, tables: {} });
    const view = await views.view(root);
    const errors = view.relations.get('errors')!;
    expect({
      names: [...view.relations.keys()],
      documents: [errors.document === root, errors.base?.document === a],
      declaration: errors.base?.base === declared,
      scalars: errors.scalars === declared.scalars,
    }).toEqual({
      names: ['logs', 'errors'],
      documents: [true, true],
      declaration: true,
      scalars: true,
    });
  });

  it('refuses a name two imports give, even when both reach the same table', async () => {
    const documents = new Map([
      ['logs', logs],
      ['a', frame('a', { imports: { logs: { tables: LOGS } }, tables: {} })],
    ]);
    await expect(
      new FrameViews(makeResolver(documents), TEST_VIEW_DIALECT).view(
        frame('root', { imports: { a: { tables: LOGS }, logs: { tables: LOGS } }, tables: {} }),
      ),
    ).rejects.toMatchObject({
      detail: {
        kind: 'duplicate_table',
        table: 'logs',
        paths: ['/view/imports/a', '/view/imports/logs'],
      },
      pointer: '/view/imports/logs',
    });
  });
});
