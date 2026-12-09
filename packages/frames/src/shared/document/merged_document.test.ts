import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { resourcesDocumentKind } from '../db/resources/resources_document_kind.ts';
import { applyOverlay, resourcesOverlay } from '../override/apply_overlay.ts';
import { MergedDocument } from './merged_document.ts';

const PATH = '@frames/logs/acceleration.resources.json';
const OVERRIDES = '@frames/logs/acceleration.resources.overrides.json';
const LOCAL = '@frames/logs/.local/acceleration.resources.overrides.json';

const column = (expression: string) => ({ enabled: true, column: { table: 'logs', expression } });

function resources(value: unknown) {
  return MergedDocument.fromText(resourcesDocumentKind, JSON.stringify(value, null, 2), {
    path: PATH,
    cached: testInterning.cached,
  });
}

function overlaid(base: MergedDocument<'resources_file_definition'>, path: string, value: unknown) {
  return applyOverlay(resourcesOverlay, base, JSON.stringify(value, null, 2), path);
}

it('holds the value, the node, the refs and the fragments of its one source without an overlay', () => {
  const document = resources({ resources: { body: column('Body') } });
  const [source] = document.sources;

  expect({
    sources: document.sources.map((file) => file.path),
    definition: document.definition === source.definition,
    definitionNode: document.definitionNode === source.definitionNode,
    refs: document.refs === source.refs,
    fragments: document.getFragments() === source.getFragments(),
    staleOverrideEntries: document.staleOverrideEntries,
  }).toEqual({
    sources: [PATH],
    definition: true,
    definitionNode: true,
    refs: true,
    fragments: true,
    staleOverrideEntries: [],
  });
});

it('applies each overlay to the merged value and keeps the file of each source', () => {
  const base = resources({
    resources: { body: column('Body'), severity: column('SeverityText') },
  });
  const merged = overlaid(base, OVERRIDES, {
    resources: { severity: { enabled: false }, missing: { enabled: false } },
  });
  const local = overlaid(merged, LOCAL, {
    resources: { severity: { column: { type: 'String' } }, absent: { enabled: false } },
  });

  expect({
    path: local.path,
    sources: local.sources.map((file) => file.path),
    definition: local.definition,
    base: base.definition.resources,
    stale: local.staleOverrideEntries,
    // The node of an entry that no overlay names is the node that the base file built.
    body:
      local.definitionNode.definitions.get('body') === base.definitionNode.definitions.get('body'),
    severity: local.definitionNode.definitions.get('severity')!.parts,
    locations: {
      body: local.getLocation('/resources/body')?.line,
      severity: local.getLocation('/resources/severity')?.line,
    },
    authoredIn: local
      .sourceDocuments()
      .filter((file) => file.getLocation('/resources/severity/column/type') !== undefined)
      .map((file) => file.path),
  }).toEqual({
    path: PATH,
    sources: [PATH, OVERRIDES, LOCAL],
    definition: {
      resources: {
        body: column('Body'),
        severity: {
          enabled: false,
          column: { table: 'logs', expression: 'SeverityText', type: 'String' },
        },
      },
    },
    base: { body: column('Body'), severity: column('SeverityText') },
    stale: [
      { overlayPath: OVERRIDES, pointer: '/resources/missing' },
      { overlayPath: LOCAL, pointer: '/resources/absent' },
    ],
    body: true,
    severity: {
      table: 'logs',
      async: false,
      resource: { column: { expression: 'SeverityText', type: 'String' } },
    },
    // The last overlay that authors a pointer locates it. The base locates the rest.
    locations: { body: 3, severity: 3 },
    authoredIn: [LOCAL],
  });
});

it('reads the template files of the merged value from its entries and its template bodies', () => {
  const base = resources({
    resources: {
      replaced: { enabled: true, use: '@frames/first.templates.json#indexed' },
      kept: { enabled: true, use: './kept.templates.json#indexed' },
      own: { enabled: true, use: '#local' },
    },
    templates: {
      resources: { local: { reference: { use: '@frames/shared.templates.json#indexed' } } },
    },
  });
  const merged = overlaid(base, OVERRIDES, {
    resources: { replaced: { enabled: true, use: './second.templates.json#indexed' } },
  });

  expect({
    base: [...base.refs.templateFiles].sort(),
    merged: [...merged.refs.templateFiles].sort(),
  }).toEqual({
    base: [
      '@frames/first.templates.json',
      '@frames/logs/kept.templates.json',
      '@frames/shared.templates.json',
    ],
    merged: [
      '@frames/logs/kept.templates.json',
      '@frames/logs/second.templates.json',
      '@frames/shared.templates.json',
    ],
  });
});

it('reports the parse error and the duplicate names of its sources', () => {
  const entry = JSON.stringify(column('Body'));
  const base = MergedDocument.fromText(
    resourcesDocumentKind,
    `{
  // A comment is no strict JSON.
  "resources": { "body": ${entry}, "body": ${entry} }
}`,
    { path: PATH, cached: testInterning.cached },
  );
  const merged = overlaid(base, OVERRIDES, { resources: { body: { enabled: false } } });

  expect({
    syntaxError: merged.syntaxError()?.kind,
    duplicateNames: [...merged.duplicateNames],
  }).toEqual({ syntaxError: 'jsonc', duplicateNames: ['body'] });
});

it('keeps the materialization issues of the values that the merged value still holds', () => {
  const outside = { reference: { '@block/frame': '../../outside' } };
  const base = resources({ templates: { blocks: { kept: outside, replaced: outside } } });
  // The override schema of a resources file accepts no block templates.
  const merged = applyOverlay(
    resourcesOverlay,
    base,
    JSON.stringify({
      templates: {
        blocks: { replaced: { reference: { '@block/frame': './inside' } }, added: outside },
      },
    }),
    OVERRIDES,
    { schemaValidation: false },
  );

  const pointers = (document: MergedDocument) =>
    document.materializationIssues.map(({ kind, pointer }) => `${kind} ${pointer}`);
  expect({ base: pointers(base), merged: pointers(merged) }).toEqual({
    base: [
      'frame_reference /templates/blocks/kept/reference/@block~1frame',
      'frame_reference /templates/blocks/replaced/reference/@block~1frame',
    ],
    merged: [
      'frame_reference /templates/blocks/kept/reference/@block~1frame',
      'frame_reference /templates/blocks/added/reference/@block~1frame',
    ],
  });
});

it('builds nodes only for the entries that an overlay changes', () => {
  const base = resources({
    resources: {
      body: column('Body'),
      severity: column('SeverityText'),
      trace: column('TraceId'),
    },
    templates: { resources: { span: { reference: { column: column('SpanId').column } } } },
  });
  /** The query node constructions of the overlay's parse and merge, one line per node kind and path. */
  const constructions = (overlay: unknown) => {
    const accounting = enableNodeAccounting();
    try {
      overlaid(base, OVERRIDES, overlay);
      return accounting
        .report()
        .totals.map((row) => `${row.kind} ${row.path} ${row.constructions}`)
        .sort();
    } finally {
      disableNodeAccounting();
    }
  };

  expect({
    unchanged: constructions({}),
    oneEntry: constructions({ resources: { severity: { enabled: false } } }),
  }).toEqual({
    unchanged: ['document_definition uncached 1', 'resources_file_definition uncached 1'],
    oneEntry: [
      'document_definition uncached 1',
      'resource_definition uncached 1',
      'resources_file_definition uncached 1',
    ],
  });
});
