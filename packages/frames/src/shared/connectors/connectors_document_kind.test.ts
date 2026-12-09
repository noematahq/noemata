import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { applyOverlay, connectorsOverlay } from '../override/apply_overlay.ts';
import { connectorsDocumentKind } from './connectors_document_kind.ts';
import { ParameterizedConnectorDefinitionNode } from './parameterized_connector_definition_node.ts';

const PATH = '@frames/team.connectors.json';

const LOG = { '@expr/log': { message: 'sent' } };

/** The nodes of `document` by name: each entry's pointer and secret inputs, and each template's body pointer. */
function serializeNodes(document: MergedDocument<'connectors_file_definition'>) {
  return {
    definitions: Object.fromEntries(
      [...document.definitionNode.definitions].map(([key, node]) => [
        key,
        { pointer: node.pointer, secretInputs: node.secretInputs },
      ]),
    ),
    templates: Object.fromEntries(
      [...document.definitionNode.connectorTemplates].map(([name, node]) => [
        name,
        node instanceof ParameterizedConnectorDefinitionNode
          ? { inputCollisions: node.inputCollisions, body: node.definition.pointer }
          : { body: node.pointer },
      ]),
    ),
  };
}

it('builds a definition node for each entry and each template when the document parses', () => {
  const document = MergedDocument.fromText(
    connectorsDocumentKind,
    JSON.stringify({
      connectors: {
        inline: {
          enabled: true,
          input: {
            type: 'object',
            properties: { text: { type: 'string' }, token: { type: 'string', format: 'secret' } },
          },
          execute: LOG,
        },
        ops: { enabled: false, use: './providers.templates.json#post' },
        malformed: 'post',
      },
      templates: {
        connectors: {
          plain: { reference: { execute: LOG } },
          post: {
            partial: {
              parameters: { type: 'object', properties: { text: {}, channel: {} } },
              template: {
                input: { type: 'object', properties: { text: { type: 'string' } } },
                execute: LOG,
              },
            },
          },
          no_body: { partial: { parameters: { type: 'object', properties: {} } } },
        },
      },
    }),
    { path: PATH, cached: testInterning.cached },
  );

  expect(serializeNodes(document)).toEqual({
    definitions: {
      inline: { pointer: '/connectors/inline', secretInputs: ['token'] },
      ops: { pointer: '/connectors/ops', secretInputs: [] },
    },
    templates: {
      plain: { body: '/templates/connectors/plain/reference' },
      post: { inputCollisions: ['text'], body: '/templates/connectors/post/partial/template' },
    },
  });
  expect(document.definitionNode.definitions.get('ops')!.definition).toEqual({
    enabled: false,
    use: '@frames/providers.templates.json#post',
  });
});

it('keeps the base node of each entry and template that an overlay leaves unchanged', () => {
  const base = MergedDocument.fromText(
    connectorsDocumentKind,
    JSON.stringify({
      connectors: {
        kept: { enabled: true, execute: LOG },
        disabled: { enabled: true, execute: LOG },
      },
      templates: {
        connectors: {
          kept: { reference: { execute: LOG } },
          replaced: { reference: { execute: LOG } },
        },
      },
    }),
    { path: PATH, cached: testInterning.cached },
  );
  const merged = applyOverlay(
    connectorsOverlay,
    base,
    JSON.stringify({
      connectors: { disabled: { enabled: false } },
      templates: {
        connectors: { replaced: { reference: { description: 'Logs.', execute: LOG } } },
      },
    }),
    '@frames/team.connectors.overrides.json',
  );
  const shared = <N>(nodes: ReadonlyMap<string, N>, inherited: ReadonlyMap<string, N>) =>
    Object.fromEntries([...nodes].map(([name, node]) => [name, node === inherited.get(name)]));
  expect({
    definitions: shared(merged.definitionNode.definitions, base.definitionNode.definitions),
    templates: shared(
      merged.definitionNode.connectorTemplates,
      base.definitionNode.connectorTemplates,
    ),
  }).toEqual({
    definitions: { kept: true, disabled: false },
    templates: { kept: true, replaced: false },
  });
  expect(merged.definitionNode.definitions.get('disabled')!.definition.enabled).toBe(false);
});
