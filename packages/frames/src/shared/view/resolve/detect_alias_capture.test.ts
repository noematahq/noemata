import { describe, it, expect } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import type { FrameDocumentResolver } from '../../document/frame_document_resolver.ts';
import { TEST_VIEW_DIALECT } from '../../testing/test_view_dialect.ts';
import type { MergedDocument } from '../../document/merged_document.ts';
import { documentFromDefinition } from '../../testing/document_from_definition.ts';
import { FrameViews } from '../../testing/frame_views.ts';
import { detectAliasCaptureHazards, type AliasCaptureHazard } from './detect_alias_capture.ts';

function makeFrame(name: string, view: ViewDefinition): MergedDocument<'frame_definition'> {
  const definition: FrameDefinition = { view };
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

async function hazardsFor(
  view: ViewDefinition,
  resolver: FrameDocumentResolver = noopResolver,
): Promise<AliasCaptureHazard[]> {
  const compiled = await new FrameViews(resolver, TEST_VIEW_DIALECT).view(makeFrame('root', view));
  return detectAliasCaptureHazards(compiled).sort((a, b) =>
    a.renamingAlias.localeCompare(b.renamingAlias),
  );
}

describe('detectAliasCaptureHazards', () => {
  it('returns nothing for a single-table view', async () => {
    expect(await hazardsFor({ tables: { otel_logs: { table: {} } } })).toEqual([]);
  });

  it('does not flag the recommended bare-base + renaming decoupling', async () => {
    // The documented safe pattern: `otel_logs` bare (no where/scalars) plus a
    // renaming `errors` over it. The bare base drops as a no-op CTE, so nothing
    // captures the renaming alias's FROM.
    expect(
      await hazardsFor({
        tables: {
          otel_logs: { table: {} },
          errors: { table: { from: 'otel_logs', where: "SeverityText = 'ERROR'" } },
        },
      }),
    ).toEqual([]);
  });

  it('does not flag a derivation of a table that reads a query level', async () => {
    // `queries` reads a table function, so its table name is its alias and no
    // `FROM queries` exists for the `queries` CTE to capture.
    expect(
      await hazardsFor({
        tables: {
          queries: { table: { from: "merge('system', '^query_log$')", where: 'type = 2' } },
          selects: { table: { from: 'queries', where: "query_kind = 'Select'" } },
        },
      }),
    ).toEqual([]);
  });

  it('flags a renaming alias over a WHERE-scoped sibling', async () => {
    expect(
      await hazardsFor({
        tables: {
          otel_metrics_sum: { table: { where: "ServiceName = 'collector'" } },
          host_process_metrics: { table: { from: 'otel_metrics_sum' } },
        },
      }),
    ).toEqual([{ renamingAlias: 'host_process_metrics', physicalTable: 'otel_metrics_sum' }]);
  });

  it('flags a renaming alias over a sibling that defines scalars', async () => {
    expect(
      await hazardsFor({
        tables: {
          otel_metrics_sum: { table: { with: { Total: 'sum(Value)' } } },
          host_process_metrics: { table: { from: 'otel_metrics_sum' } },
        },
      }),
    ).toEqual([{ renamingAlias: 'host_process_metrics', physicalTable: 'otel_metrics_sum' }]);
  });

  it('flags the pair when the scoped sibling arrives through an import', async () => {
    const collector = makeFrame('collector', {
      tables: { otel_metrics_sum: { table: { where: "ServiceName = 'collector'" } } },
    });
    expect(
      await hazardsFor(
        {
          imports: { collector: { tables: ['otel_metrics_sum'] } },
          tables: { host_process_metrics: { table: { from: 'otel_metrics_sum' } } },
        },
        makeResolver({ collector }),
      ),
    ).toEqual([{ renamingAlias: 'host_process_metrics', physicalTable: 'otel_metrics_sum' }]);
  });

  it('does not flag a renaming alias whose physical table is not a sibling alias', async () => {
    expect(
      await hazardsFor({ tables: { errors: { table: { from: 'otel_logs', where: 'x = 1' } } } }),
    ).toEqual([]);
  });
});
