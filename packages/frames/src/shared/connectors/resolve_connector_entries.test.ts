import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { contextDocument } from '../templates/template_registry.ts';
import { connectorsDocumentKind } from './connectors_document_kind.ts';
import { resolveConnectorEntries } from './resolve_connector_entries.ts';

function document(definition: unknown, path: string): MergedDocument<'connectors_file_definition'> {
  return MergedDocument.fromText(connectorsDocumentKind, JSON.stringify(definition), {
    path,
    cached: testInterning.cached,
  });
}

function templatesDocument(
  definition: unknown,
  path: string,
): MergedDocument<'templates_file_definition'> {
  return MergedDocument.fromText(templatesDocumentKind, JSON.stringify(definition), {
    path,
    cached: testInterning.cached,
  });
}

const providers = () =>
  templatesDocument(
    {
      templates: {
        connectors: {
          post: {
            partial: {
              parameters: {
                type: 'object',
                properties: {
                  credential: { type: 'string', format: 'secret' },
                  channel: { type: 'string', default: 'C0' },
                },
                required: ['credential'],
              },
              template: {
                input: { type: 'object', properties: { text: { type: 'string' } } },
                execute: { '@expr/log': { message: 'post' } },
              },
            },
          },
          plain: { reference: { execute: { '@expr/log': { message: 'plain' } } } },
          clash: {
            partial: {
              parameters: { type: 'object', properties: { text: {} } },
              template: {
                input: { type: 'object', properties: { text: { type: 'string' } } },
                execute: { '@expr/log': { message: 'clash' } },
              },
            },
          },
          leaky: {
            reference: {
              input: {
                type: 'object',
                properties: { token: { type: 'string', format: 'secret' } },
              },
              execute: { '@expr/log': { message: 'leaky' } },
            },
          },
        },
      },
    },
    '@frames/providers.templates.json',
  );

function resolve(connectors: Record<string, unknown>) {
  const source = providers();
  const team = document({ connectors }, '@frames/team.connectors.json');
  const { entries, errors } = resolveConnectorEntries(
    team,
    [contextDocument(source.path, source.definition.templates, source)],
    { validate: true },
  );
  return {
    entries: entries.map(({ key, template, connector }) => ({
      key,
      template,
      params: connector.params,
      enabled: connector.enabled,
    })),
    errors: errors.map((error) => error.message),
  };
}

it('resolves uses against provider templates and keeps inline entries', () => {
  expect(
    resolve({
      ops: {
        enabled: true,
        use: {
          ref: './providers.templates.json#post',
          params: { credential: { '@expr/secret': '@frames/c.secret.json' } },
        },
      },
      plain: { enabled: false, use: './providers.templates.json#plain' },
      inline: { enabled: true, execute: { '@expr/log': { message: 'inline' } } },
    }),
  ).toEqual({
    entries: [
      {
        key: 'ops',
        template: '@frames/providers.templates.json#/connector/post',
        params: { credential: { '@expr/secret': '@frames/c.secret.json' } },
        enabled: true,
      },
      {
        key: 'plain',
        template: '@frames/providers.templates.json#/connector/plain',
        params: {},
        enabled: false,
      },
      {
        key: 'inline',
        template: null,
        params: {},
        enabled: true,
      },
    ],
    errors: [],
  });
});

it('reports unknown, missing, and colliding parameter names without evaluating values', () => {
  expect(
    resolve({
      unknown: {
        enabled: true,
        use: {
          ref: './providers.templates.json#post',
          params: { credential: { '@expr/secret': '@frames/c.secret.json' }, chan: 'x' },
        },
      },
      plaintext: {
        enabled: true,
        use: { ref: './providers.templates.json#post', params: { credential: 'xoxb-plaintext' } },
      },
      leaky: { enabled: true, use: './providers.templates.json#leaky' },
      inline_leaky: {
        enabled: true,
        input: { type: 'object', properties: { token: { type: 'string', format: 'secret' } } },
        execute: { '@expr/log': { message: 'inline' } },
      },
      missing: { enabled: true, use: { ref: './providers.templates.json#post', params: {} } },
      clash: {
        enabled: true,
        use: { ref: './providers.templates.json#clash', params: { text: 't' } },
      },
      absent: { enabled: true, use: './providers.templates.json#nope' },
      shorthand: { enabled: true, use: './providers.templates.json#post' },
    }).errors,
  ).toEqual([
    'Connector "unknown" in "@frames/team.connectors.json" (/connectors/unknown/use): Connector template has no parameter "chan".',
    'Connector "plaintext" in "@frames/team.connectors.json" (/connectors/plaintext/use): Connector template parameter "credential" is a secret; bind it to { "@expr/secret": "<path>.secret.json" }.',
    'Connector "leaky" in "@frames/team.connectors.json" (/connectors/leaky/use): Connector template "@frames/providers.templates.json#/connector/leaky" declares input "token" as a secret; credentials are configuration parameters.',
    'Connector "inline_leaky" in "@frames/team.connectors.json" (/connectors/inline_leaky): Connector "inline_leaky" declares input "token" as a secret; credentials are configuration parameters.',
    'Connector "missing" in "@frames/team.connectors.json" (/connectors/missing/use): Connector template requires parameter "credential".',
    'Connector "clash" in "@frames/team.connectors.json" (/connectors/clash/use): Connector template "@frames/providers.templates.json#/connector/clash" declares "text" both as a parameter and as input.',
    'Connector "absent" in "@frames/team.connectors.json" (/connectors/absent/use): No connector template "@frames/providers.templates.json#/connector/nope".',
    'Connector "shorthand" in "@frames/team.connectors.json" (/connectors/shorthand/use): Connector template "@frames/providers.templates.json#/connector/post" accepts parameters; use the object form { ref, params }.',
  ]);
});
