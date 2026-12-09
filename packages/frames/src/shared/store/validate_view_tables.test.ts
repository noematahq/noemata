import { describe, it, expect } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import type { FrameDocumentResolver } from '../document/frame_document_resolver.ts';
import { FrameViews } from '../testing/frame_views.ts';
import { TEST_VIEW_DIALECT } from '../testing/test_view_dialect.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { validateViewTables } from './validate_view_tables.ts';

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

/** Compile `root` and validate its tables, deriving `localAliases` as production does. */
async function warningsFor(root: ViewDefinition, resolver: FrameDocumentResolver = noopResolver) {
  const view = await new FrameViews(resolver, TEST_VIEW_DIALECT).view(makeFrame('root', root));
  return validateViewTables(view, new Set(Object.keys(root.tables)));
}

const scopedSibling: ViewDefinition['tables'] = {
  otel_metrics_sum: { table: { where: "ServiceName = 'collector'" } },
  host_process_metrics: { table: { from: 'otel_metrics_sum' } },
};

describe('validateViewTables', () => {
  it('warns on a locally-declared capture pair', async () => {
    const issues = await warningsFor({ tables: scopedSibling });
    expect(issues).toHaveLength(1);
    expect(issues[0].kind).toBe('view_alias_captures_physical_table');
    expect(issues[0].pointer).toBe('/view/tables/host_process_metrics');
    expect(issues[0].message).toContain('host_process_metrics');
    expect(issues[0].message).toContain('otel_metrics_sum');
    expect(issues[0].message).toContain('AliasCapturesPhysicalTableError');
    expect(issues[0].message).toContain('@frames/@noemata/docs/frames/views.md');
  });

  it('warns when a local renaming alias sits over an imported scoped sibling', async () => {
    const collector = makeFrame('collector', {
      tables: { otel_metrics_sum: { table: { where: "ServiceName = 'collector'" } } },
    });
    const issues = await warningsFor(
      {
        imports: { collector: { tables: ['otel_metrics_sum'] } },
        tables: { host_process_metrics: { table: { from: 'otel_metrics_sum' } } },
      },
      makeResolver({ collector }),
    );
    expect(issues).toHaveLength(1);
    // The renaming alias is local, so the pointer targets it (the actionable side).
    expect(issues[0].pointer).toBe('/view/tables/host_process_metrics');
  });

  it('does not re-warn a frame that only imports a view already holding the whole pair', async () => {
    const combined = makeFrame('combined', { tables: scopedSibling });
    const issues = await warningsFor(
      {
        imports: { combined: { tables: ['otel_metrics_sum', 'host_process_metrics'] } },
        tables: {},
      },
      makeResolver({ combined }),
    );
    expect(issues).toEqual([]);
  });

  it('warns the frame that declares the whole pair (both sides local)', async () => {
    const view = await new FrameViews(noopResolver, TEST_VIEW_DIALECT).view(
      makeFrame('combined', { tables: scopedSibling }),
    );
    const issues = validateViewTables(view, new Set(['otel_metrics_sum', 'host_process_metrics']));
    expect(issues).toHaveLength(1);
  });

  it('stays silent on the recommended bare-base + renaming decoupling', async () => {
    const issues = await warningsFor({
      tables: {
        otel_logs: { table: {} },
        errors: { table: { from: 'otel_logs', where: "SeverityText = 'ERROR'" } },
      },
    });
    expect(issues).toEqual([]);
  });
});
