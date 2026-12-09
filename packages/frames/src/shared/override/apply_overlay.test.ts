import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import type { DocumentKindName } from '../document/document_kinds.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { PageDefinitionNode } from '../document/page_definition_node.ts';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { collectUsedTypes } from '../document/used_fragment_types.ts';
import {
  ViewTableDefinitionNode,
  ViewTimeseriesDefinitionNode,
} from '../document/view_relation_definition_node.ts';
import { applyOverlay, frameOverlay, pageOverlay, type OverlayKind } from './apply_overlay.ts';

/**
 * Applies `overlay` to `base`, with the override schema unless `options`
 * disables it. Returns the merged document and the query node constructions
 * of the overlay's parse and merge, one line per node kind and construction
 * path.
 */
function applyCounted<K extends DocumentKindName>(
  kind: OverlayKind<K>,
  base: MergedDocument<K>,
  overlay: unknown,
  options = { schemaValidation: true },
) {
  const accounting = enableNodeAccounting();
  try {
    const merged = applyOverlay(
      kind,
      base,
      JSON.stringify(overlay),
      base.path.replace(/\.json$/, '.overrides.json'),
      options,
    );
    const constructions = accounting
      .report()
      .totals.map((row) => `${row.kind} ${row.path} ${row.constructions}`)
      .sort();
    return { merged, constructions };
  } finally {
    disableNodeAccounting();
  }
}

/**
 * Applies a page overlay without the override schema. The sections that the
 * page overlays of these tests state hold no title, and one holds a query
 * that the override schema does not accept.
 */
function applyPageCounted(base: MergedDocument<'page_definition'>, overlay: unknown) {
  return applyCounted(pageOverlay, base, overlay, { schemaValidation: false });
}

describe('a frame overlay', () => {
  const PATH = '@frames/spans.frame.json';

  const BASE = {
    scope: { where: "ServiceName != ''" },
    view: {
      tables: {
        spans: {
          table: {
            from: 'otel_traces',
            where: "SpanKind = 'Server'",
            timestamp: 'Timestamp',
            with: {
              DurationMs: 'Duration / 1000000',
              Service: 'ServiceName',
              Status: { value: { expression: 'StatusCode', title: 'Status' } },
            },
          },
        },
        requests: {
          timeseries: {
            from: 'otel_metrics_sum',
            where: "MetricName = 'http.server.requests'",
            timestamp: 'TimeUnix',
            identity: ['ServiceName', 'MetricName'],
            descriptive: ['MetricUnit'],
            with: { Route: "Attributes['http.route']" },
          },
        },
      },
    },
  };

  function frame(value: unknown, path = PATH) {
    return MergedDocument.fromText(frameDocumentKind, JSON.stringify(value), {
      path,
      cached: testInterning.cached,
    });
  }

  it('builds no view node for an overlay that changes nothing in the view', () => {
    const base = frame(BASE);
    const { merged, constructions } = applyCounted(frameOverlay, base, {});
    expect(constructions).toEqual([
      'document_definition uncached 1',
      'frame_definition uncached 1',
    ]);
    expect({
      kind: merged.kind,
      sources: merged.sources.map((source) => source.path),
      view: merged.definitionNode.view === base.definitionNode.view,
      scopeWhere: merged.definitionNode.scopeWhere === base.definitionNode.scopeWhere,
    }).toEqual({
      kind: 'frame_definition',
      sources: [PATH, '@frames/spans.frame.overrides.json'],
      view: true,
      scopeWhere: true,
    });
  });

  it('builds the node of the one field an overlay changes and the nodes that hold it', () => {
    const base = frame(BASE);
    const { merged, constructions } = applyCounted(frameOverlay, base, {
      view: { tables: { spans: { table: { where: "SpanKind = 'Client'" } } } },
    });
    expect(constructions).toEqual([
      'authored uncached 1',
      'document_definition uncached 1',
      'frame_definition uncached 1',
      'syntax adopted 1',
      'view_definition uncached 1',
      'view_table_definition uncached 1',
    ]);
    const before = base.definitionNode.view.tables.get('spans');
    const after = merged.definitionNode.view.tables.get('spans');
    if (
      !(before instanceof ViewTableDefinitionNode) ||
      !(after instanceof ViewTableDefinitionNode)
    ) {
      throw new TypeError('The spans entry is a table.');
    }
    expect({
      entry: after === before,
      where: after.body.where === before.body.where,
      timestamp: after.body.timestamp === before.body.timestamp,
      scalars: after.body.scalars === before.body.scalars,
      requests:
        merged.definitionNode.view.tables.get('requests') ===
        base.definitionNode.view.tables.get('requests'),
      scopeWhere: merged.definitionNode.scopeWhere === base.definitionNode.scopeWhere,
    }).toEqual({
      entry: false,
      where: false,
      timestamp: true,
      scalars: true,
      requests: true,
      scopeWhere: true,
    });
  });

  it('keeps the nodes of the unchanged fields and scalars of a changed timeseries entry', () => {
    const base = frame(BASE);
    const { merged, constructions } = applyCounted(frameOverlay, base, {
      view: { tables: { requests: { timeseries: { with: { Method: 'HttpMethod' } } } } },
    });
    expect(constructions).toEqual([
      'authored uncached 1',
      'document_definition uncached 1',
      'frame_definition uncached 1',
      'syntax adopted 1',
      'view_definition uncached 1',
      'view_scalars_definition uncached 1',
      'view_timeseries_definition uncached 1',
    ]);
    const before = base.definitionNode.view.tables.get('requests');
    const after = merged.definitionNode.view.tables.get('requests');
    if (
      !(before instanceof ViewTimeseriesDefinitionNode) ||
      !(after instanceof ViewTimeseriesDefinitionNode)
    ) {
      throw new TypeError('The requests entry is a timeseries.');
    }
    expect({
      where: after.body.where === before.body.where,
      identity: after.body.identity === before.body.identity,
      descriptive: after.body.descriptive === before.body.descriptive,
      route:
        after.body.scalars!.definitions.get('Route') ===
        before.body.scalars!.definitions.get('Route'),
      names: [...after.body.scalars!.definitions.keys()],
    }).toEqual({
      where: true,
      identity: true,
      descriptive: true,
      route: true,
      names: ['Route', 'Method'],
    });
  });

  it('keeps an issue of the base for an import the overlay leaves, and takes the overlay issue for one it states', () => {
    const base = frame(
      {
        view: {
          imports: { '../../outside': { tables: ['spans'] } },
          tables: { spans: { table: { from: 'otel_traces', timestamp: 'Timestamp' } } },
        },
      },
      '@frames/docker/index.frame.json',
    );
    const issue = {
      kind: 'frame_reference',
      message: '"../../outside" leaves @frames/.',
      pointer: '/view/imports/..~1..~1outside',
    };
    const untouched = applyCounted(frameOverlay, base, {
      view: { tables: { spans: { table: { where: "SpanKind = 'Server'" } } } },
    }).merged;
    // The override schema check reports the issue of an overlay, so this overlay merges without it.
    const restated = applyCounted(
      frameOverlay,
      base,
      { view: { imports: { '../../outside': { where: "ServiceName != ''" } } } },
      { schemaValidation: false },
    ).merged;

    expect({
      base: base.materializationIssues,
      untouched: untouched.materializationIssues,
      restated: restated.materializationIssues,
      // The location of the issue is in the file that states the import last.
      files: [untouched, restated].map(
        (document) =>
          document.sources.findLast((source) => source.getLocation(issue.pointer) !== undefined)
            ?.path,
      ),
    }).toEqual({
      base: [issue],
      untouched: [issue],
      restated: [issue],
      files: ['@frames/docker/index.frame.json', '@frames/docker/index.frame.overrides.json'],
    });
  });
});

describe('a page overlay', () => {
  const PATH = '@frames/services/index.page.json';

  const section = (table: string) => ({
    '@block/text': { text: { '@expr/query': { from: table, select: 'ServiceName' } } },
  });

  function page(value: unknown, path = PATH) {
    return MergedDocument.fromText(pageDocumentKind, JSON.stringify(value), {
      path,
      cached: testInterning.cached,
    });
  }

  const queryInput = (document: MergedDocument<'page_definition'>, child: string) =>
    (
      document.getFragment(`/routes/children/${child}/@block~1text/text`) as {
        '@expr/query': object;
      }
    )['@expr/query'];

  it('builds the query definition node of the one section an overlay replaces', () => {
    const base = page({
      page: { '@block/outlet': {} },
      routes: { children: { kept: section('spans'), replaced: section('logs') } },
    });
    const nothing = applyPageCounted(base, {});
    const { merged, constructions } = applyPageCounted(base, {
      routes: { children: { replaced: section('metrics') } },
    });

    expect({
      nothing: nothing.constructions,
      constructions,
      kind: merged.kind,
      node: merged.definitionNode instanceof PageDefinitionNode,
      count: merged.definitionNode.body.get('@expr/query')?.size,
      kept:
        merged.definitionNode.query('@expr/query', queryInput(merged, 'kept')) ===
        base.definitionNode.query('@expr/query', queryInput(base, 'kept')),
      replaced: merged.definitionNode.query('@expr/query', queryInput(merged, 'replaced'))?.body,
      dropped: merged.definitionNode.query('@expr/query', queryInput(base, 'replaced')),
    }).toEqual({
      nothing: ['document_definition uncached 1', 'page_definition uncached 1'],
      constructions: [
        'document_definition uncached 1',
        'page_definition uncached 1',
        'query_definition uncached 1',
      ],
      kind: 'page_definition',
      node: true,
      count: 2,
      kept: true,
      replaced: { '@expr/query': { from: 'metrics', select: 'ServiceName' } },
      dropped: undefined,
    });
  });

  it('indexes the shorthand types and the references of the page an overlay supplies', () => {
    const base = page(
      { page: { '@block/use': './unused.templates.json#card' } },
      '@frames/test.page.json',
    );
    const { merged } = applyPageCounted(base, {
      page: {
        '@block/context': {
          extend: { name: 'hello' },
          '@block/use': { ref: './active.templates.json#card', params: {} },
        },
      },
    });

    expect({
      types: [...collectUsedTypes(merged.definition).blocks].sort(),
      refs: [...merged.refs.templateFiles].sort(),
      pointers: [...merged.getFragments()]
        .map(([pointer, fragment]) => [pointer, merged.getPointer(fragment)])
        .sort(),
    }).toEqual({
      types: ['@block/context', '@block/use'],
      refs: ['@frames/active.templates.json'],
      pointers: [
        ['/page', '/page'],
        ['/page/@block~1context/@block~1use', '/page/@block~1context/@block~1use'],
      ],
    });
  });

  it('keeps the template files of the Markdown cells of a text the overlay leaves', () => {
    const cells = (refs: Record<string, string>) =>
      Object.entries(refs)
        .map(([key, ref]) => ['```block', JSON.stringify({ [key]: ref }), '```'].join('\n'))
        .join('\n');
    const base = page(
      {
        page: { '@block/outlet': {} },
        routes: {
          children: {
            kept: {
              '@block/md': cells({
                '@block/use': './kept.templates.json#/block/card',
                '@block/use_lazy': './kept_lazy.templates.json#/block/card',
              }),
            },
            replaced: {
              '@block/md': cells({ '@block/use': './replaced.templates.json#/block/card' }),
            },
          },
        },
      },
      '@frames/docs/index.page.json',
    );
    const { merged } = applyPageCounted(base, {
      routes: {
        children: {
          replaced: { '@block/md': cells({ '@block/use_lazy': './overlay.templates.json#card' }) },
        },
      },
    });
    const refs = (document: MergedDocument<'page_definition'>) => ({
      templateFiles: [...document.refs.templateFiles].sort(),
      lazyTemplateFiles: [...document.refs.lazyTemplateFiles].sort(),
    });

    expect({ base: refs(base), merged: refs(merged) }).toEqual({
      base: {
        templateFiles: ['@frames/docs/kept.templates.json', '@frames/docs/replaced.templates.json'],
        lazyTemplateFiles: ['@frames/docs/kept_lazy.templates.json'],
      },
      merged: {
        templateFiles: ['@frames/docs/kept.templates.json'],
        lazyTemplateFiles: [
          '@frames/docs/kept_lazy.templates.json',
          '@frames/docs/overlay.templates.json',
        ],
      },
    });
  });

  it('keeps an issue of the base for a section the overlay leaves, and drops it for one it replaces', () => {
    const base = page(
      {
        page: { '@block/outlet': {} },
        routes: {
          children: {
            outside: { '@block/frame': '../../outside' },
            other: { '@block/text': 'other' },
          },
        },
      },
      '@frames/docker/index.page.json',
    );
    const issue = {
      kind: 'frame_reference',
      message: '"../../outside" leaves @frames/.',
      pointer: '/routes/children/outside/@block~1frame',
    };

    expect({
      base: base.materializationIssues,
      untouched: applyPageCounted(base, {
        routes: { children: { other: { '@block/text': 'changed' } } },
      }).merged.materializationIssues,
      replaced: applyPageCounted(base, {
        routes: { children: { outside: { '@block/text': 'inside' } } },
      }).merged.materializationIssues,
    }).toEqual({ base: [issue], untouched: [issue], replaced: [] });
  });
});
