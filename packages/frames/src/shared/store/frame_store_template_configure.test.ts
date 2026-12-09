import { expect, it } from 'vitest';
import type { JSONSchemaObjectType } from '@noemata/tinyschema';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';

const PARAMETERS: JSONSchemaObjectType = {
  type: 'object',
  properties: { service: { type: 'string' }, threshold: { type: 'number', default: 2 } },
  required: ['service'],
};

it('reports a configure whose fields do not match the parameters, in validation and the listing', async () => {
  const files = await createFrameFixture({
    '@frames/rules.templates.json': {
      templates: {
        workflows: {
          broken: {
            partial: {
              parameters: PARAMETERS,
              configure: { form: { fields: [{ key: 'params.limit', number: {} }] } },
              template: { execute: { threshold: { from: 'logs', value: 'count()' } } },
            },
          },
          fixed: {
            partial: {
              parameters: PARAMETERS,
              configure: {
                wizard: {
                  steps: [{ title: 'Target', fields: [{ key: 'params.service', text: {} }] }],
                },
              },
              template: { execute: { threshold: { from: 'logs', value: 'count()' } } },
            },
          },
        },
      },
    },
    '@frames/providers.templates.json': {
      templates: {
        connectors: {
          post: {
            partial: {
              parameters: { type: 'object', properties: { url: { type: 'string' } } },
              configure: {
                form: {
                  fields: [
                    { key: 'params.url', text: {} },
                    { key: 'params.url', text: {} },
                  ],
                },
              },
              template: { execute: { '@expr/log': { message: 'post' } } },
            },
          },
        },
      },
    },
  });
  const store = files.store();
  try {
    const [validation, listing] = await Promise.all([
      store.validateAll(),
      store.listTemplates({ paths: null, owner: null }),
    ]);
    expect({
      diagnostics: serializeDiagnosticsById(validation.diagnostics.errors),
      errors: [...listing.errors].map(([path, errors]) => [
        path,
        errors.map((error) => error.message),
      ]),
    }).toEqual({
      diagnostics: {
        '@frames/providers.templates.json': [
          '/templates/connectors/post/configure Form field "params.url" is declared twice.',
        ],
        '@frames/rules.templates.json': [
          '/templates/workflows/broken/configure Form field "params.limit" does not name a template parameter.',
          '/templates/workflows/broken/configure Required template parameter "service" has no form field "params.service".',
        ],
      },
      errors: [
        ['@frames/providers.templates.json', ['Form field "params.url" is declared twice.']],
        [
          '@frames/rules.templates.json',
          [
            'Form field "params.limit" does not name a template parameter.\nRequired template parameter "service" has no form field "params.service".',
          ],
        ],
      ],
    });
  } finally {
    store.dispose();
  }
});

it('reports a missing template file referenced by a configure preview', async () => {
  const files = await createFrameFixture({
    '@frames/forms/rules.templates.json': {
      templates: {
        workflows: {
          previewed: {
            partial: {
              parameters: PARAMETERS,
              configure: {
                form: {
                  preview: { '@block/use': './absent.templates.json#preview' },
                  fields: [{ key: 'params.service', text: {} }],
                },
              },
              template: { execute: { threshold: { from: 'logs', value: 'count()' } } },
            },
          },
        },
      },
    },
  });
  const store = files.store();
  try {
    const validation = await store.validateAll();
    expect(serializeDiagnosticsById(validation.diagnostics.errors)).toEqual({
      '@frames/forms/rules.templates.json': [
        '/templates/workflows/previewed/partial/configure/form/preview References missing template file "@frames/forms/absent.templates.json"',
      ],
    });
  } finally {
    store.dispose();
  }
});
