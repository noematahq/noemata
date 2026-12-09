import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { MergedDocument } from '../../document/merged_document.ts';
import { applyOverlay, resourcesOverlay } from '../../override/apply_overlay.ts';
import { ParameterizedResourceDefinitionNode } from './parameterized_resource_definition_node.ts';
import { resourcesDocumentKind } from './resources_document_kind.ts';

const PATH = '@frames/logs/acceleration.resources.json';

/** The nodes of `document` by name: each entry's pointer and kept parts, and each template's body pointer. */
function serializeNodes(document: MergedDocument<'resources_file_definition'>) {
  return {
    definitions: Object.fromEntries(
      [...document.definitionNode.definitions].map(([key, node]) => [
        key,
        { pointer: node.pointer, holdsExpression: node.holdsExpression, parts: node.parts ?? null },
      ]),
    ),
    templates: Object.fromEntries(
      [...document.definitionNode.resourceTemplates].map(([name, node]) => [
        name,
        node instanceof ParameterizedResourceDefinitionNode
          ? { parameters: Object.keys(node.parameters.properties), body: node.definition.pointer }
          : { body: node.pointer },
      ]),
    ),
  };
}

it('builds a definition node for each entry and each template when the document parses', () => {
  const document = MergedDocument.fromText(
    resourcesDocumentKind,
    JSON.stringify({
      resources: {
        body: { enabled: true, column: { table: 'logs', expression: 'Body', async: true } },
        severity: {
          enabled: false,
          column: { table: 'logs', expression: { '@expr/from_settings': 'severity' } },
        },
        recent: { enabled: true, inline_view: { query: { from: 'otel_logs' } } },
        shared: { enabled: true, use: { ref: './shared.templates.json#indexed', params: {} } },
        malformed: 1,
      },
      templates: {
        resources: {
          plain: { reference: { projection: { table: 'logs', order_by: ['ServiceName'] } } },
          indexed: {
            partial: {
              parameters: { type: 'object', properties: { column: { type: 'string' } } },
              template: { column: { table: 'logs', expression: { '@expr/get': 'column' } } },
            },
          },
          no_body: { reference: 1 },
          two_bodies: { reference: {}, partial: {} },
        },
      },
    }),
    { path: PATH, cached: testInterning.cached },
  );

  expect(serializeNodes(document)).toEqual({
    definitions: {
      body: {
        pointer: '/resources/body',
        holdsExpression: false,
        parts: { table: 'logs', async: true, resource: { column: { expression: 'Body' } } },
      },
      severity: { pointer: '/resources/severity', holdsExpression: true, parts: null },
      recent: { pointer: '/resources/recent', holdsExpression: false, parts: null },
      shared: { pointer: '/resources/shared', holdsExpression: false, parts: null },
    },
    templates: {
      plain: { body: '/templates/resources/plain/reference' },
      indexed: { parameters: ['column'], body: '/templates/resources/indexed/partial/template' },
    },
  });
  expect(document.definitionNode.definitions.get('shared')!.definition).toEqual({
    enabled: true,
    use: { ref: '@frames/logs/shared.templates.json#indexed', params: {} },
  });
});

it('builds no node from a root that is no object', () => {
  const document = MergedDocument.fromText(resourcesDocumentKind, '[]', {
    path: PATH,
    cached: testInterning.cached,
  });
  expect(serializeNodes(document)).toEqual({ definitions: {}, templates: {} });
});

it('keeps the base node of each entry and template that an overlay leaves unchanged', () => {
  const base = MergedDocument.fromText(
    resourcesDocumentKind,
    JSON.stringify({
      resources: {
        kept: { enabled: true, column: { table: 'logs', expression: 'Body' } },
        disabled: { enabled: true, column: { table: 'logs', expression: 'SeverityText' } },
        retyped: { enabled: true, column: { table: 'logs', expression: 'TraceId' } },
      },
      templates: {
        resources: {
          kept: { reference: { column: { table: 'logs', expression: 'SpanId' } } },
          replaced: { reference: { column: { table: 'logs', expression: 'ServiceName' } } },
        },
      },
    }),
    { path: PATH, cached: testInterning.cached },
  );
  const merged = applyOverlay(
    resourcesOverlay,
    base,
    JSON.stringify({
      resources: {
        disabled: { enabled: false },
        retyped: { column: { type: 'String' } },
        added: { enabled: true, column: { table: 'logs', expression: 'EventName' } },
      },
      templates: {
        resources: {
          replaced: { reference: { column: { table: 'logs', expression: 'HostName' } } },
        },
      },
    }),
    '@frames/logs/acceleration.resources.overrides.json',
  );
  const shared = <N>(nodes: ReadonlyMap<string, N>, inherited: ReadonlyMap<string, N>) =>
    Object.fromEntries([...nodes].map(([name, node]) => [name, node === inherited.get(name)]));
  expect({
    definitions: shared(merged.definitionNode.definitions, base.definitionNode.definitions),
    templates: shared(
      merged.definitionNode.resourceTemplates,
      base.definitionNode.resourceTemplates,
    ),
  }).toEqual({
    definitions: { kept: true, disabled: false, retyped: false, added: false },
    templates: { kept: true, replaced: false },
  });
  expect(serializeNodes(merged).definitions).toMatchObject({
    disabled: { parts: { resource: { column: { expression: 'SeverityText' } } } },
    retyped: { parts: { resource: { column: { expression: 'TraceId', type: 'String' } } } },
  });
  expect(merged.definitionNode.definitions.get('disabled')!.definition.enabled).toBe(false);
});
