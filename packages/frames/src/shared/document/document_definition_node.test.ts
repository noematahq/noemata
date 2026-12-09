import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { connectorsDocumentKind } from '../connectors/connectors_document_kind.ts';
import { resourcesDocumentKind } from '../db/resources/resources_document_kind.ts';
import { applyOverlay, resourcesOverlay, workflowsOverlay } from '../override/apply_overlay.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { workflowsDocumentKind } from '../workflows/workflows_document_kind.ts';
import type { DocumentDefinitionNode } from './document_definition_node.ts';
import { FrameDefinitionNode } from './frame_definition_node.ts';
import { frameDocumentKind } from './frame_document_kind.ts';
import { MergedDocument } from './merged_document.ts';
import { pageDocumentKind } from './page_document_kind.ts';

const QUERY = { '@expr/query': { from: 'spans', select: 'ServiceName' } };
const RESOURCE = { enabled: true, column: { table: 'logs', expression: 'Body' } };
const CONNECTOR = { call: { '@expr/literal': null } };
const WORKFLOW = { execute: { threshold: { from: 'logs', value: 'count()', limit: 5 } } };

/** The names of the nodes that `node` holds in each of its maps, and the number of its query definitions. */
function serialize(node: DocumentDefinitionNode) {
  const held = node as DocumentDefinitionNode &
    Partial<
      Record<
        'definitions' | 'resourceTemplates' | 'connectorTemplates' | 'workflowTemplates',
        ReadonlyMap<string, unknown>
      >
    >;
  const names = (nodes: ReadonlyMap<string, unknown> | undefined) =>
    nodes === undefined ? undefined : [...nodes.keys()];
  return {
    kind: node.kind,
    queries: [...node.body.values()].reduce((count, byInput) => count + byInput.size, 0),
    tables: node instanceof FrameDefinitionNode ? [...node.view.tables.keys()] : undefined,
    definitions: names(held.definitions),
    resourceTemplates: names(held.resourceTemplates),
    connectorTemplates: names(held.connectorTemplates),
    workflowTemplates: names(held.workflowTemplates),
  };
}

test('the definition node of each file kind holds every node its document builds at parse', () => {
  const text = (value: unknown) => JSON.stringify(value);
  const documents = {
    frame: MergedDocument.fromText(
      frameDocumentKind,
      text({ view: { tables: { spans: { table: { from: 'otel_traces' } } } } }),
      { path: '@frames/a/index.frame.json', cached: testInterning.cached },
    ),
    emptyFrame: MergedDocument.fromText(frameDocumentKind, '[]', {
      path: '@frames/b/index.frame.json',
      cached: testInterning.cached,
    }),
    page: MergedDocument.fromText(
      pageDocumentKind,
      text({ page: { '@block/text': { value: QUERY } } }),
      {
        path: '@frames/a/index.page.json',
        cached: testInterning.cached,
      },
    ),
    resources: MergedDocument.fromText(
      resourcesDocumentKind,
      text({
        resources: { body: RESOURCE },
        templates: { resources: { indexed: { reference: RESOURCE } } },
      }),
      { path: '@frames/a/a.resources.json', cached: testInterning.cached },
    ),
    connectors: MergedDocument.fromText(
      connectorsDocumentKind,
      text({
        connectors: { notify: CONNECTOR },
        templates: { connectors: { page: { reference: CONNECTOR } } },
      }),
      { path: '@frames/a/a.connectors.json', cached: testInterning.cached },
    ),
    workflows: MergedDocument.fromText(
      workflowsDocumentKind,
      text({
        workflows: { errors: WORKFLOW },
        templates: { workflows: { burn: { reference: WORKFLOW } }, expr: { rows: QUERY } },
      }),
      { path: '@frames/a/a.workflows.json', cached: testInterning.cached },
    ),
    templates: MergedDocument.fromText(
      templatesDocumentKind,
      text({
        templates: {
          resources: { indexed: { reference: RESOURCE } },
          connectors: { page: { reference: CONNECTOR } },
          workflows: { burn: { reference: WORKFLOW } },
          expr: { rows: { reference: QUERY } },
        },
      }),
      { path: '@frames/a/a.templates.json', cached: testInterning.cached },
    ),
    emptyResources: MergedDocument.fromText(resourcesDocumentKind, '[]', {
      path: '@frames/a/b.resources.json',
      cached: testInterning.cached,
    }),
  };
  expect(
    Object.fromEntries(
      Object.entries(documents).map(([name, document]) => [
        name,
        serialize(document.definitionNode),
      ]),
    ),
  ).toEqual({
    frame: { kind: 'frame_definition', queries: 0, tables: ['spans'] },
    emptyFrame: { kind: 'frame_definition', queries: 0, tables: [] },
    page: { kind: 'page_definition', queries: 1 },
    resources: {
      kind: 'resources_file_definition',
      queries: 0,
      definitions: ['body'],
      resourceTemplates: ['indexed'],
    },
    connectors: {
      kind: 'connectors_file_definition',
      queries: 0,
      definitions: ['notify'],
      connectorTemplates: ['page'],
    },
    workflows: {
      kind: 'workflows_file_definition',
      queries: 1,
      definitions: ['errors'],
      workflowTemplates: ['burn'],
    },
    templates: {
      kind: 'templates_file_definition',
      queries: 1,
      resourceTemplates: ['indexed'],
      connectorTemplates: ['page'],
      workflowTemplates: ['burn'],
    },
    emptyResources: {
      kind: 'resources_file_definition',
      queries: 0,
      definitions: [],
      resourceTemplates: [],
    },
  });
});

test('the definition node of a merge keeps the base nodes of unchanged entries', () => {
  const workflows = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({ workflows: { kept: WORKFLOW, changed: WORKFLOW } }),
    { path: '@frames/a/a.workflows.json', cached: testInterning.cached },
  );
  const mergedWorkflows = applyOverlay(
    workflowsOverlay,
    workflows,
    JSON.stringify({ workflows: { changed: { title: 'Changed' } } }),
    '@frames/b/a.workflows.overrides.json',
  );
  const resources = MergedDocument.fromText(
    resourcesDocumentKind,
    JSON.stringify({ resources: { kept: RESOURCE, changed: RESOURCE } }),
    { path: '@frames/a/a.resources.json', cached: testInterning.cached },
  );
  const mergedResources = applyOverlay(
    resourcesOverlay,
    resources,
    JSON.stringify({ resources: { changed: { enabled: false } } }),
    '@frames/b/a.resources.overrides.json',
  );
  const kept = (
    merged: { definitions: ReadonlyMap<string, unknown> },
    base: { definitions: ReadonlyMap<string, unknown> },
    name: string,
  ) => merged.definitions.get(name) === base.definitions.get(name);
  expect({
    workflows: [...mergedWorkflows.definitionNode.definitions.keys()],
    workflowKept: kept(mergedWorkflows.definitionNode, workflows.definitionNode, 'kept'),
    workflowChanged: kept(mergedWorkflows.definitionNode, workflows.definitionNode, 'changed'),
    resources: [...mergedResources.definitionNode.definitions.keys()],
    resourceKept: kept(mergedResources.definitionNode, resources.definitionNode, 'kept'),
    resourceChanged: kept(mergedResources.definitionNode, resources.definitionNode, 'changed'),
  }).toEqual({
    workflows: ['kept', 'changed'],
    workflowKept: true,
    workflowChanged: false,
    resources: ['kept', 'changed'],
    resourceKept: true,
    resourceChanged: false,
  });
});
