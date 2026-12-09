import { describe, expect, it } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type {
  ViewDefinition,
  ViewParameterValue,
} from '@noemata/frames-schema/view/view_definition.ts';
import { q } from '@noemata/sql/query_node.ts';
import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import { makeResolver } from '../../document/frame_document_resolver.ts';
import { ViewResolutionError } from '../resolve/view_resolution_error.ts';
import { authoredExpression, predicateText } from '../../testing/predicate_text.ts';
import { FrameViews } from '../../testing/frame_views.ts';
import { TEST_VIEW_DIALECT } from '../../testing/test_view_dialect.ts';
import type { MergedDocument } from '../../document/merged_document.ts';
import { documentFromDefinition } from '../../testing/document_from_definition.ts';
import type { ViewNode } from './view_node.ts';

function frame(name: string, view: ViewDefinition, scope?: FrameDefinition['scope']) {
  return documentFromDefinition(
    frameDocumentKind,
    { view, ...(scope ? { scope } : {}) },
    { path: `@frames/${name}.frame.json` },
  );
}

const ALL: ViewParameterValue = { array: [{ literal: '' }] };
const HOST: ViewParameterValue = { array: [{ identifier: '_host_frame_id' }] };

/** The core detection view's shape: an abstract table and two named bindings. */
const detections = frame('detections', {
  tables: {
    logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } },
    all_frame_detections: {
      parameterized_table: {
        parameters: ['frames'],
        table: { from: 'logs', where: 'arrayExists(f -> f = FrameId, frames)' },
      },
    },
    frame_detections: { table: { from: 'all_frame_detections', params: { frames: ALL } } },
    detections: {
      table: { from: 'all_frame_detections', params: { frames: HOST }, disable_auto_scope: true },
    },
    all_alerts: { table: { from: 'all_frame_detections', where: 'IsAlert' } },
  },
});

/** Each concrete table's scalars and opt-out, and each abstract table's unbound parameters, for `toEqual`. */
function describeView(view: ViewNode): Record<string, unknown> {
  return Object.fromEntries([
    ...[...view.relations].map(([name, table]) => {
      return [
        name,
        {
          scalars: [...table.scalars.keys()],
          ...(table.disableAutoScope ? { disableAutoScope: true } : {}),
        },
      ];
    }),
    ...[...view.parameterizedRelations].map(([name, table]) => [
      name,
      {
        scalars: [...table.scalars.keys()],
        parameters: [...table.parameters],
      },
    ]),
  ]);
}

async function viewOf(
  document: MergedDocument<'frame_definition'>,
  documents: Record<string, MergedDocument<'frame_definition'>> = {},
) {
  return new FrameViews(makeResolver(new Map(Object.entries(documents))), TEST_VIEW_DIALECT).view(
    document,
  );
}

async function error(
  document: MergedDocument<'frame_definition'>,
  documents: Record<string, MergedDocument<'frame_definition'>> = {},
) {
  try {
    await viewOf(document, documents);
  } catch (caught) {
    if (ViewResolutionError.is(caught)) {
      return caught.detail;
    }
    throw caught;
  }
  return 'resolved';
}

describe('parameterized tables', () => {
  it('keeps an abstract table abstract and makes each binding a concrete table with the value as a scalar', async () => {
    const view = await viewOf(detections);
    expect(describeView(view)).toEqual({
      logs: { scalars: [] },
      all_frame_detections: { scalars: [], parameters: ['frames'] },
      frame_detections: { scalars: ['frames'] },
      detections: { scalars: ['frames'], disableAutoScope: true },
      all_alerts: { scalars: [], parameters: ['frames'] },
    });
    const bound = view.relations.get('detections')!.scalars.get('frames')!;
    expect('expression' in bound && authoredExpression(bound.expression)).toEqual(
      q.uncached.list([q.uncached.ident('_host_frame_id')]),
    );
  });

  it('keeps abstract tables apart from the tables a block or a query reads', async () => {
    const view = await viewOf(detections);
    expect([...view.relations.keys()]).toEqual(['logs', 'frame_detections', 'detections']);
    expect([...view.parameterizedRelations.keys()]).toEqual(['all_frame_detections', 'all_alerts']);
    expect([...view.relations.keys()]).toEqual(['logs', 'frame_detections', 'detections']);
  });

  it('shares the abstract table’s predicate node with every binding', async () => {
    const view = await viewOf(detections);
    const abstract = view.parameterizedRelations.get('all_frame_detections')!.where[0];
    expect(view.relations.get('frame_detections')!.where[0]).toBe(abstract);
    expect(view.relations.get('detections')!.where[0]).toBe(abstract);
  });

  it('rejects a binding of a parameter the base does not declare, and params without a base', async () => {
    expect(
      await error(
        frame('a', {
          tables: {
            base: { parameterized_table: { parameters: ['x'], table: { from: 't' } } },
            bound: { table: { from: 'base', params: { x: { literal: 1 }, y: { literal: 2 } } } },
          },
        }),
      ),
    ).toEqual({ kind: 'unknown_parameter', table: 'bound', name: 'y' });
    expect(
      await error(frame('b', { tables: { t: { table: { params: { x: { literal: 1 } } } } } })),
    ).toEqual({ kind: 'params_without_base', table: 't' });
  });

  it('rejects a derived table that redefines an inherited scalar or binds through `with`', async () => {
    expect(
      await error(
        frame('a', {
          tables: {
            base: { table: { from: 't', with: { Sev: 'SeverityText' } } },
            child: { table: { from: 'base', with: { Sev: 'lower(SeverityText)' } } },
          },
        }),
      ),
    ).toEqual({ kind: 'redefined_scalar', table: 'child', name: 'Sev' });
    expect(
      await error(
        frame('b', {
          tables: {
            base: { parameterized_table: { parameters: ['x'], table: { from: 't' } } },
            child: { table: { from: 'base', with: { x: '1' } } },
          },
        }),
      ),
    ).toEqual({ kind: 'redefined_scalar', table: 'child', name: 'x' });
  });
});

describe('entry checks', () => {
  it('rejects a scalar named like a column the chain reads (R2), in a derivation and in an import', async () => {
    const base = frame('base', {
      tables: {
        logs: { table: { from: 'otel_logs', with: { Sev: 'lower(SeverityText)' } } },
        slow: { table: { from: 'logs', where: 'Duration > 1000' } },
      },
    });
    expect(
      await error(
        frame('a', {
          tables: {
            logs: { table: { from: 'otel_logs', with: { Sev: 'lower(SeverityText)' } } },
            errors: { table: { from: 'logs', with: { SeverityText: "'ERROR'" } } },
          },
        }),
      ),
    ).toEqual({ kind: 'shadowed_column', table: 'errors', name: 'SeverityText' });
    expect(
      await error(
        frame('b', {
          imports: { base: { tables: ['logs', 'slow'], with: { Duration: '1' } } },
          tables: {},
        }),
        {
          base,
        },
      ),
    ).toEqual({ kind: 'shadowed_column', table: 'slow', name: 'Duration' });
    expect(
      await error(
        frame('c', {
          imports: { base: { tables: ['logs', 'slow'], with: { Sev2: 'Sev' } } },
          tables: {},
        }),
        {
          base,
        },
      ),
    ).toEqual('resolved');
  });

  it('keeps the column reads of a base table, which every table extending it checks', async () => {
    const view = await viewOf(
      frame('a', {
        tables: {
          logs: {
            table: {
              from: 'otel_logs',
              where: 'Duration > (SELECT max(Limit) FROM limits)',
              with: { Sev: 'lower(l.SeverityText)' },
            },
          },
          errors: { table: { from: 'logs', with: { IsError: "Sev = 'error'" } } },
          warnings: { table: { from: 'logs', with: { IsWarning: "Sev = 'warn'" } } },
        },
      }),
    );
    const logs = view.relations.get('logs')!;
    const reads = logs.columnReads;
    expect({
      reads: [...reads].sort(),
      kept: logs.columnReads === reads,
    }).toEqual({
      reads: ['Duration', 'Limit', 'SeverityText', 'l.SeverityText', 'limits'],
      kept: true,
    });
  });

  it('reads the column reads of a table from its base, unless it restates the timestamp', async () => {
    const view = await viewOf(
      frame('a', {
        tables: {
          logs: {
            table: {
              from: 'otel_logs',
              timestamp: 'Timestamp',
              where: 'Duration > 0',
              with: { Sev: 'lower(SeverityText)' },
            },
          },
          errors: { table: { from: 'logs', with: { IsError: "Sev = 'error'" } } },
          critical: { table: { from: 'errors', where: "Body != ''" } },
          unchanged: { table: { from: 'logs' } },
          late: { table: { from: 'logs', timestamp: 'ObservedTimestamp', with: { X: '1' } } },
        },
      }),
    );
    const reads = (name: string) => [...view.relations.get(name)!.columnReads].sort().join(' ');
    expect({
      errors: reads('errors'),
      critical: reads('critical'),
      unchanged:
        view.relations.get('unchanged')!.columnReads === view.relations.get('logs')!.columnReads,
      late: reads('late'),
    }).toEqual({
      errors: 'Duration Sev SeverityText Timestamp',
      critical: 'Body Duration Sev SeverityText Timestamp',
      unchanged: true,
      late: 'Duration ObservedTimestamp SeverityText',
    });
  });

  it('allows a scalar named like a lambda parameter the chain binds', async () => {
    expect(
      await error(
        frame('a', {
          tables: {
            logs: {
              table: { from: 'otel_logs', with: { Mapped: 'arrayMap(x -> x + 1, Values)' } },
            },
            fixed: { table: { from: 'logs', with: { x: '7' } } },
          },
        }),
      ),
    ).toEqual('resolved');
  });

  it('rejects a scalar named like a column a measure of the chain reads', async () => {
    expect(
      await error(
        frame('a', {
          tables: {
            bytes: {
              timeseries: {
                from: 'otel_metrics_sum',
                timestamp: 'TimeUnix',
                identity: ['Attributes'],
                with: { Bytes: { counter: { value: 'Value', temporality: 'cumulative' } } },
              },
            },
            fixed: { table: { from: 'bytes', with: { Value: '99' } } },
          },
        }),
      ),
    ).toEqual({ kind: 'shadowed_column', table: 'fixed', name: 'Value' });
  });

  it('rejects SQL text the dialect cannot parse when the table is built', async () => {
    expect(
      await error(frame('a', { tables: { t: { table: { from: 'otel_logs', where: 'a =' } } } })),
    ).toMatchObject({ kind: 'unparsed_sql', table: 't', field: 'where' });
    expect(
      await error(
        frame('b', { tables: { t: { table: { from: 'otel_logs', with: { X: 'lower(' } } } } }),
      ),
    ).toMatchObject({ kind: 'unparsed_sql', table: 't', field: 'with.X' });
    expect(
      await error(
        frame('c', {
          tables: {
            t: {
              timeseries: {
                from: 'otel_metrics_gauge',
                timestamp: 'TimeUnix',
                identity: ['Attributes', 'bad('],
              },
            },
          },
        }),
      ),
    ).toMatchObject({ kind: 'unparsed_sql', table: 't', field: 'identity[1]' });
  });
});

describe('imports of abstract tables', () => {
  it('refuses a list that names an abstract table', async () => {
    expect(
      await error(
        frame('root', {
          imports: { detections: { tables: ['all_frame_detections'] } },
          tables: {},
        }),
        { detections },
      ),
    ).toEqual({ kind: 'abstract_table', table: 'all_frame_detections', parameters: ['frames'] });
  });

  it('binds an abstract table in a map entry under the importer’s name, with the import’s additions', async () => {
    const view = await viewOf(
      frame('root', {
        imports: {
          detections: {
            where: "Env = 'prod'",
            tables: {
              mine: {
                from: 'all_frame_detections',
                params: { frames: { array: [{ literal: '@mine' }] } },
                disable_auto_scope: true,
              },
              alerts: { from: 'all_alerts', params: { frames: ALL } },
              detections: {},
            },
          },
        },
        tables: {},
      }),
      { detections },
    );
    expect(describeView(view)).toEqual({
      mine: { scalars: ['frames'], disableAutoScope: true },
      alerts: { scalars: ['frames'] },
      detections: { scalars: ['frames'], disableAutoScope: true },
    });
    expect(view.relations.get('mine')!.where.map(predicateText)).toEqual([
      "Env = 'prod'",
      'arrayExists(f -> f = FrameId, frames)',
    ]);
  });

  it('refuses a map entry that leaves a parameter unbound', async () => {
    expect(
      await error(
        frame('root', {
          imports: { detections: { tables: { mine: { from: 'all_frame_detections' } } } },
          tables: {},
        }),
        { detections },
      ),
    ).toEqual({ kind: 'abstract_table', table: 'mine', parameters: ['frames'] });
  });

  it('refuses a named entry whose name another import gives', async () => {
    const combined = frame('combined', {
      imports: { detections: { tables: ['detections'] } },
      tables: {},
    });
    expect(
      await error(
        frame('root', {
          imports: {
            combined: { tables: ['detections'] },
            detections: {
              tables: { detections: { from: 'all_frame_detections', params: { frames: ALL } } },
            },
          },
          tables: {},
        }),
        { detections, combined },
      ),
    ).toEqual({
      kind: 'duplicate_table',
      table: 'detections',
      paths: ['/view/imports/combined', '/view/imports/detections'],
    });
  });

  it('derives a local table from a table a named entry binds', async () => {
    const combined = frame('combined', {
      imports: { detections: { tables: ['logs'] } },
      tables: {},
    });
    const view = await viewOf(
      frame('root', {
        imports: {
          combined: { tables: ['logs'] },
          detections: {
            tables: { detections: { from: 'all_frame_detections', params: { frames: ALL } } },
          },
        },
        tables: { mine: { table: { from: 'detections', where: 'IsAlert' } } },
      }),
      { detections, combined },
    );
    const bound = view.relations.get('mine')!.scalars.get('frames')!;
    expect('expression' in bound && authoredExpression(bound.expression)).toEqual(
      q.uncached.list([q.uncached.string('')]),
    );
    expect(view.relations.get('mine')!.disableAutoScope).toBe(false);
    expect(view.relations.get('mine')!.where.map(predicateText)).toEqual([
      'arrayExists(f -> f = FrameId, frames)',
      'IsAlert',
    ]);
  });

  it('refuses a local derivation that names an imported abstract table', async () => {
    expect(
      await error(
        frame('root', {
          imports: { detections: { tables: ['detections'] } },
          tables: { mine: { table: { from: 'all_frame_detections', params: { frames: ALL } } } },
        }),
        { detections },
      ),
    ).toEqual({ kind: 'params_without_base', table: 'mine' });
  });
});
