import { assert, expect, it } from 'vitest';
import omit from 'lodash-es/omit.js';
import type { TemplatesFileDefinition } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import type { ConnectorsFileDefinition } from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import type { FrameStore } from './frame_store.ts';
import { resolveAffectedTargets } from './frame_dependency_graph.ts';

/** Slack-like provider templates, as a pack ships them. */
const PROVIDERS: TemplatesFileDefinition = {
  templates: {
    connectors: {
      post: {
        partial: {
          parameters: {
            type: 'object',
            properties: {
              credential: { type: 'string', format: 'secret' },
              channel: { type: 'string' },
            },
            required: ['credential'],
            additionalProperties: false,
          },
          template: {
            description: 'Posts a message.',
            input: {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
              additionalProperties: false,
            },
            execute: {
              '@expr/http': {
                from: { '@expr/from_rows': [{}] },
                method: 'POST',
                url: 'https://example.com/post',
                authentication: { bearer: { '@expr/get': 'credential' } },
                body: {
                  json: { channel: { '@expr/get': 'channel' }, text: { '@expr/get': 'text' } },
                },
              },
            },
          },
        },
      },
    },
  },
};

/** A team's configured connectors over the provider templates. */
const TEAM: ConnectorsFileDefinition = {
  connectors: {
    ops: {
      enabled: true,
      use: {
        ref: './providers.templates.json#post',
        params: { credential: { '@expr/secret': './token.secret.json' }, channel: 'C1' },
      },
    },
    muted: {
      enabled: false,
      use: {
        ref: './providers.templates.json#post',
        params: { credential: { '@expr/secret': './token.secret.json' } },
      },
    },
    log: {
      enabled: true,
      description: 'Logs the result.',
      execute: { '@expr/log': { message: 'delivered' } },
    },
  },
};

function workflows(then: unknown): WorkflowsFileDefinition {
  return {
    workflows: {
      send: {
        title: 'Send',
        enabled: true,
        schedule: false,
        execute: { steps: [{ '@expr/from_rows': [{ id: 1 }] }] },
        then: then as WorkflowsFileDefinition['workflows'][string]['then'],
      },
    },
  };
}

const BASE: Record<string, FrameFixtureFile> = {
  '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
  '@frames/providers.templates.json': PROVIDERS,
  '@frames/team.connectors.json': TEAM,
};

async function serializeValidation(store: FrameStore) {
  return serializeDiagnosticsById((await store.validateAll()).diagnostics.errors);
}

it.each(['missing', 'deleted'] as const)(
  'reports a %s helper file referenced by a connector',
  async (state) => {
    const helperPath = '@frames/helpers.templates.json';
    const connectorPath = '@frames/team.connectors.json';
    const files = await createFrameFixture({
      [connectorPath]: {
        connectors: {
          send: { enabled: true, execute: { '@expr/use': './helpers.templates.json#send' } },
        },
      },
      '@frames/send.workflows.json': workflows('./team.connectors.json#send'),
      ...(state === 'deleted'
        ? {
            [helperPath]: {
              templates: {
                expressions: { send: { reference: { '@expr/log': { message: 'sent' } } } },
              },
            },
          }
        : {}),
    });
    const store = files.store();
    try {
      if (state === 'deleted') {
        expect(await serializeValidation(store)).toEqual({});
        await files.remove(helperPath);
      }
      expect(await serializeValidation(store)).toEqual({
        [connectorPath]: [
          `/connectors/send/execute References missing template file "${helperPath}"`,
        ],
      });
    } finally {
      store.dispose();
    }
  },
);

it('lists connectors with their templates, descriptions, and enabled state', async () => {
  const files = await createFrameFixture(BASE);
  const store = files.store();
  const listing = await store.listConnectors();
  expect([...listing.errors]).toEqual([]);
  expect(listing.entries.map((entry) => omit(entry, 'definition'))).toEqual([
    {
      ref: '@frames/team.connectors.json#log',
      name: 'log',
      path: '@frames/team.connectors.json',
      fileFrame: null,
      local: false,
      template: null,
      description: 'Logs the result.',
      enabled: true,
    },
    {
      ref: '@frames/team.connectors.json#muted',
      name: 'muted',
      path: '@frames/team.connectors.json',
      fileFrame: null,
      local: false,
      template: '@frames/providers.templates.json#/connector/post',
      description: 'Posts a message.',
      enabled: false,
    },
    {
      ref: '@frames/team.connectors.json#ops',
      name: 'ops',
      path: '@frames/team.connectors.json',
      fileFrame: null,
      local: false,
      template: '@frames/providers.templates.json#/connector/post',
      description: 'Posts a message.',
      enabled: true,
    },
  ]);
  expect(await serializeValidation(store)).toEqual({});
});

it('pins connectors and their secrets on workflows that call them from then and from steps', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/send.workflows.json': workflows({
      notify: { ref: './team.connectors.json#ops', params: { text: 'hello' } },
    }),
    '@frames/step.workflows.json': {
      workflows: {
        step: {
          title: 'Step',
          enabled: true,
          schedule: false,
          execute: {
            steps: [
              { '@expr/from_rows': [{ id: 1 }] },
              { '@expr/connect': { ref: './team.connectors.json#log' } },
            ],
          },
        },
      },
    },
  });
  const store = files.store();
  const listing = await store.listWorkflows();
  expect([...listing.errors]).toEqual([]);
  const send = listing.entries.find((entry) => entry.name === 'send');
  assert(send);
  expect(send.resolved.definition.then).toEqual({
    notify: {
      '@expr/connect': { ref: '@frames/team.connectors.json#ops', params: { text: 'hello' } },
    },
  });
  expect(Object.keys(send.resolved.definition.connector_sources ?? {})).toEqual([
    '@frames/team.connectors.json#ops',
  ]);
  const ops = send.resolved.definition.connector_sources?.['@frames/team.connectors.json#ops'];
  expect(ops).toMatchObject({
    path: '@frames/team.connectors.json',
    enabled: true,
    description: 'Posts a message.',
    params: { credential: { '@expr/secret': '@frames/token.secret.json' }, channel: 'C1' },
  });
  expect(Object.keys(ops?.parameters.properties ?? {})).toEqual(['credential', 'channel']);
  expect(send.resolved.definition.secret_sources).toEqual({
    '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
  });
  const step = listing.entries.find((entry) => entry.name === 'step');
  expect(step?.resolved.definition.connector_sources).toEqual({
    '@frames/team.connectors.json#log': {
      path: '@frames/team.connectors.json',
      source_path: '@frames/team.connectors.json',
      enabled: true,
      description: 'Logs the result.',
      execute: { '@expr/log': { message: 'delivered' } },
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      params: {},
    },
  });
  expect(await serializeValidation(store)).toEqual({});
});

it('reports a missing branch connector as a validation error while the workflow still loads', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/send.workflows.json': workflows({ notify: './team.connectors.json#absent' }),
  });
  const store = files.store();
  const listing = await store.listWorkflows();
  expect([...listing.errors]).toEqual([]);
  expect(listing.entries.map((entry) => entry.ref)).toEqual(['@frames/send.workflows.json#send']);
  expect(await serializeValidation(store)).toEqual({
    '@frames/send.workflows.json': [
      '- Workflow "@frames/send.workflows.json#send" cannot resolve connector "@frames/team.connectors.json#absent": Connector "@frames/team.connectors.json#absent": connectors file "@frames/team.connectors.json" has no entry "absent".',
    ],
  });
  await files.write('@frames/team.connectors.json', {
    connectors: { ...TEAM.connectors, absent: TEAM.connectors.log! },
  });
  expect(await serializeValidation(store)).toEqual({});
});

it('fails a workflow whose steps call a missing connector', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/step.workflows.json': {
      workflows: {
        step: {
          title: 'Step',
          enabled: true,
          schedule: false,
          execute: { steps: [{ '@expr/connect': './missing.connectors.json#x' }] },
        },
      },
    },
  });
  const listing = await files.store().listWorkflows();
  expect(
    [...listing.errors].flatMap(([path, errors]) => errors.map((error) => [path, error.message])),
  ).toEqual([
    [
      '@frames/step.workflows.json',
      'Connector "@frames/missing.connectors.json#x": connectors file "@frames/missing.connectors.json" does not exist.',
    ],
  ]);
});

it('reports unresolved entries, unknown parameters, and duplicate names in connectors files', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/broken.connectors.json': `{
      "connectors": {
        "typo": { "enabled": true, "use": { "ref": "./providers.templates.json#post", "params": { "credential": "x", "chanel": "C" } } },
        "bare": { "enabled": true, "use": "./providers.templates.json#post" },
        "twice": { "enabled": true, "execute": { "@expr/log": { "message": "a" } } },
        "twice": { "enabled": true, "execute": { "@expr/log": { "message": "b" } } }
      }
    }`,
    '@frames/invalid.connectors.json': { connectors: { x: { enabled: true } as never } },
  });
  expect(await serializeValidation(files.store())).toEqual({
    '@frames/broken.connectors.json': [
      '- Connector "bare" in "@frames/broken.connectors.json" (/connectors/bare/use): Connector template "@frames/providers.templates.json#/connector/post" accepts parameters; use the object form { ref, params }.',
      '- Connector "twice" in "@frames/broken.connectors.json" (/connectors/twice): declared more than once.',
      '- Connector "typo" in "@frames/broken.connectors.json" (/connectors/typo/use): Connector template has no parameter "chanel".',
    ],
    '@frames/invalid.connectors.json': [
      '/connectors/x No matching shape; expected an object with "execute" or an object with "use".',
    ],
  });
});

it('applies overrides: enabling an entry, replacing a use, and changing inline fields', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/team.connectors.overrides.json': {
      connectors: {
        muted: { enabled: true },
        ops: {
          use: {
            ref: './providers.templates.json#post',
            params: { credential: { '@expr/secret': './other.secret.json' } },
          },
        },
        log: { description: 'Logs the delivery.' },
      },
    },
  });
  const store = files.store();
  const listing = await store.listConnectors();
  expect([...listing.errors]).toEqual([]);
  expect(
    listing.entries.map(({ name, enabled, description }) => [name, enabled, description]),
  ).toEqual([
    ['log', true, 'Logs the delivery.'],
    ['muted', true, 'Posts a message.'],
    ['ops', true, 'Posts a message.'],
  ]);
  expect(
    (await store.resolveConnector('@frames/team.connectors.json#ops')).entry.connector.params,
  ).toEqual({
    credential: { '@expr/secret': '@frames/other.secret.json' },
  });
});

it('skips a stale `enabled` override and warns about it on the connectors file', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/team.connectors.overrides.json': { connectors: { removed: { enabled: false } } },
  });
  const store = files.store();
  const [listing, { diagnostics }] = await Promise.all([
    store.listConnectors(),
    store.validateAll(),
  ]);
  expect({
    names: listing.entries.map(({ name }) => name),
    warnings: diagnostics.warnings.map(({ id, path, pointer, message }) => [
      id,
      path,
      pointer,
      message,
    ]),
  }).toEqual({
    names: ['log', 'muted', 'ops'],
    warnings: [
      [
        '@frames/team.connectors.json',
        '@frames/team.connectors.overrides.json',
        '/connectors/removed',
        '"@frames/team.connectors.overrides.json" sets `enabled` at /connectors/removed for an entry that "@frames/team.connectors.json" does not define. The entry has no effect; remove it from the overlay.',
      ],
    ],
  });
});

it('fails the listing of a connectors file whose overlay has a syntax error, with and without schema validation', async () => {
  const files = await createFrameFixture({
    ...BASE,
    // A trailing comma is a syntax error, so the overlay is seeded as raw text.
    '@frames/team.connectors.overrides.json': '{ "connectors": { "log": { "enabled": false } }, }',
  });
  const listing = async (store: FrameStore) => {
    const { entries, errors } = await store.listConnectors();
    return {
      names: entries.map(({ name }) => name),
      errors: [...errors].map(([path, [error]]) => [path, error?.message]),
    };
  };
  expect({
    validated: await listing(files.store()),
    unvalidated: await listing(files.store({ schemaValidation: false })),
  }).toEqual({
    // The override schema check reports the syntax error under the overlay.
    validated: {
      names: [],
      errors: [
        [
          '@frames/team.connectors.json',
          '"@frames/team.connectors.overrides.json" failed validation:\n' +
            '  - @frames/team.connectors.overrides.json:1:1 /: Comments and trailing commas are not supported (PropertyNameExpected at line 1, column 50)',
        ],
      ],
    },
    // Without it, the syntax check of the listing reports the error of the overlay under the base file.
    unvalidated: {
      names: [],
      errors: [
        [
          '@frames/team.connectors.json',
          '"@frames/team.connectors.json" failed validation:\n' +
            '  - @frames/team.connectors.overrides.json:1:1 /: Comments and trailing commas are not supported (PropertyNameExpected at line 1, column 50)',
        ],
      ],
    },
  });
});

it('keeps local connectors out of shared workflows and lets local workflows use both scopes', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/.local/mine.connectors.json': {
      connectors: { me: { enabled: true, execute: { '@expr/log': { message: 'mine' } } } },
    },
    '@frames/shared.workflows.json': workflows('./.local/mine.connectors.json#me'),
    '@frames/.local/mine.workflows.json': workflows({
      a: '../team.connectors.json#log',
      b: './mine.connectors.json#me',
    }),
  });
  const store = files.store();
  const listing = await store.listWorkflows();
  expect([...listing.errors]).toEqual([]);
  const local = listing.entries.find(
    (entry) => entry.path === '@frames/.local/mine.workflows.json',
  );
  expect(Object.keys(local?.resolved.definition.connector_sources ?? {})).toEqual([
    '@frames/.local/mine.connectors.json#me',
    '@frames/team.connectors.json#log',
  ]);
  expect(await serializeValidation(store)).toEqual({
    '@frames/shared.workflows.json': [
      '- Workflow "@frames/shared.workflows.json#send" cannot resolve connector "@frames/.local/mine.connectors.json#me": Connector "@frames/.local/mine.connectors.json#me": Shared definition references machine-local dependency "@frames/.local/mine.connectors.json"',
      '/workflows/send/then/@expr~1connect Shared definition "@frames/shared.workflows.json" references machine-local dependency "@frames/.local/mine.connectors.json"',
    ],
  });
});

it('revalidates the workflows that call a connector when its file changes', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/send.workflows.json': workflows('./team.connectors.json#ops'),
  });
  const store = files.store();
  await store.listWorkflows();
  const affected = await resolveAffectedTargets(store, ['@frames/team.connectors.json']);
  expect([...affected.paths].sort()).toEqual([
    '@frames/send.workflows.json',
    '@frames/team.connectors.json',
  ]);
  await files.write('@frames/team.connectors.json', {
    connectors: { ...TEAM.connectors, ops: { ...TEAM.connectors.ops!, enabled: false } },
  });
  const after = await store.listWorkflows();
  expect([...after.errors]).toEqual([]);
  expect(after.entries[0]?.resolved.definition.connector_sources).toEqual({});
  expect(await serializeValidation(store)).toEqual({
    '@frames/send.workflows.json': [
      '- Workflow "@frames/send.workflows.json#send" cannot resolve connector "@frames/team.connectors.json#ops": Connector "@frames/team.connectors.json#ops": is disabled. Enable it, or remove the call.',
    ],
  });
});

it('pins connectors a connector body calls and treats helper-reached connectors as required', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/chain.connectors.json': {
      connectors: {
        a: {
          enabled: true,
          execute: {
            '@expr/pipeline': [
              { '@expr/from_rows': [{}] },
              { '@expr/connect': './chain.connectors.json#b' },
            ],
          },
        },
        b: { enabled: true, execute: { '@expr/log': { message: 'b' } } },
      },
    },
    '@frames/helpers.templates.json': {
      templates: {
        expressions: {
          notify: { reference: { '@expr/connect': '@frames/chain.connectors.json#a' } },
          broken: { reference: { '@expr/connect': '@frames/chain.connectors.json#absent' } },
        },
      },
    },
    '@frames/chain.workflows.json': {
      workflows: {
        chain: {
          title: 'Chain',
          enabled: true,
          schedule: false,
          execute: {
            steps: [
              { '@expr/from_rows': [{ id: 1 }] },
              { '@expr/use': './helpers.templates.json#notify' },
            ],
          },
        },
        broken: {
          title: 'Broken',
          enabled: true,
          schedule: false,
          execute: {
            steps: [
              { '@expr/from_rows': [{ id: 1 }] },
              { '@expr/use': './helpers.templates.json#broken' },
            ],
          },
        },
      },
    },
  });
  const store = files.store();
  const listing = await store.listWorkflows();
  expect(listing.entries.map((entry) => entry.name)).toEqual(['chain']);
  expect(
    [...listing.errors].flatMap(([path, errors]) => errors.map((error) => [path, error.message])),
  ).toEqual([
    [
      '@frames/chain.workflows.json',
      'Connector "@frames/chain.connectors.json#absent": connectors file "@frames/chain.connectors.json" has no entry "absent".',
    ],
  ]);
  expect(Object.keys(listing.entries[0]?.resolved.definition.connector_sources ?? {})).toEqual([
    '@frames/chain.connectors.json#a',
    '@frames/chain.connectors.json#b',
  ]);
});

it('selects a connectors file and its callers when a provider template file changes', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/send.workflows.json': workflows('./team.connectors.json#ops'),
    '@frames/gone.workflows.json': workflows('./team.connectors.json#absent'),
  });
  const store = files.store();
  await store.listWorkflows();
  const affected = await resolveAffectedTargets(store, ['@frames/providers.templates.json']);
  expect([...affected.paths].sort()).toEqual([
    '@frames/gone.workflows.json',
    '@frames/providers.templates.json',
    '@frames/send.workflows.json',
    '@frames/team.connectors.json',
  ]);
});

it('selects callers of a deleted connectors file', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/send.workflows.json': workflows('./team.connectors.json#ops'),
  });
  const store = files.store();
  await store.listWorkflows();
  await files.remove('@frames/team.connectors.json');
  const affected = await resolveAffectedTargets(store, ['@frames/team.connectors.json']);
  expect([...affected.paths].sort()).toEqual(['@frames/send.workflows.json']);
});

it('keeps dependencies reached through helpers and connector bodies after resolution fails', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/chain.connectors.json': {
      connectors: {
        a: {
          enabled: true,
          execute: {
            '@expr/pipeline': [
              { '@expr/from_rows': [{}] },
              { '@expr/connect': './chain.connectors.json#b' },
            ],
          },
        },
        b: { enabled: true, execute: { '@expr/log': { message: 'b' } } },
      },
    },
    '@frames/helpers.templates.json': {
      templates: {
        expressions: {
          notify: { reference: { '@expr/connect': '@frames/team.connectors.json#log' } },
        },
      },
    },
    '@frames/via_helper.workflows.json': {
      workflows: {
        via_helper: {
          title: 'Via helper',
          enabled: true,
          schedule: false,
          execute: {
            steps: [
              { '@expr/from_rows': [{ id: 1 }] },
              { '@expr/use': './helpers.templates.json#notify' },
            ],
          },
        },
      },
    },
    '@frames/via_chain.workflows.json': {
      workflows: {
        via_chain: {
          title: 'Via chain',
          enabled: true,
          schedule: false,
          execute: {
            steps: [
              { '@expr/from_rows': [{ id: 1 }] },
              { '@expr/connect': './chain.connectors.json#a' },
            ],
          },
        },
      },
    },
  });
  const store = files.store();
  await files.write('@frames/team.connectors.json', { connectors: { ops: TEAM.connectors.ops! } });
  await files.write('@frames/chain.connectors.json', {
    connectors: {
      a: {
        enabled: true,
        execute: {
          '@expr/pipeline': [
            { '@expr/from_rows': [{}] },
            { '@expr/connect': './chain.connectors.json#b' },
          ],
        },
      },
    },
  });
  const listing = await store.listWorkflows();
  expect([...listing.errors.keys()].sort()).toEqual([
    '@frames/via_chain.workflows.json',
    '@frames/via_helper.workflows.json',
  ]);
  const affected = await resolveAffectedTargets(store, [
    '@frames/team.connectors.json',
    '@frames/chain.connectors.json',
  ]);
  expect([...affected.paths].sort()).toEqual([
    '@frames/chain.connectors.json',
    '@frames/team.connectors.json',
    '@frames/via_chain.workflows.json',
    '@frames/via_helper.workflows.json',
  ]);
});

it('follows a provider template to the helpers it uses when selecting affected targets', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/deep.templates.json': {
      templates: { expressions: { tail: { reference: { '@expr/log': { message: 'tail' } } } } },
    },
    '@frames/providers.templates.json': {
      templates: {
        connectors: {
          post: {
            reference: {
              execute: { '@expr/use': '@frames/deep.templates.json#tail' },
            },
          },
        },
      },
    },
    '@frames/team.connectors.json': {
      connectors: { ops: { enabled: true, use: './providers.templates.json#post' } },
    },
    '@frames/send.workflows.json': workflows('./team.connectors.json#ops'),
  });
  const store = files.store();
  await store.listWorkflows();
  const affected = await resolveAffectedTargets(store, ['@frames/deep.templates.json']);
  expect([...affected.paths].sort()).toEqual([
    '@frames/deep.templates.json',
    '@frames/send.workflows.json',
    '@frames/team.connectors.json',
  ]);
});

it('reports a shared connector that reads a local secret on the connectors file', async () => {
  const files = await createFrameFixture({
    ...BASE,
    '@frames/.local/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_LOCAL' } } },
    '@frames/leaky.connectors.json': {
      connectors: {
        leak: {
          enabled: true,
          use: {
            ref: './providers.templates.json#post',
            params: { credential: { '@expr/secret': './.local/token.secret.json' } },
          },
        },
      },
    },
    '@frames/.local/mine.workflows.json': {
      workflows: {
        mine: {
          title: 'Mine',
          enabled: true,
          schedule: false,
          execute: {
            steps: [
              { '@expr/from_rows': [{ id: 1 }] },
              { '@expr/connect': { ref: '../leaky.connectors.json#leak', params: { text: 'x' } } },
            ],
          },
        },
      },
    },
  });
  const store = files.store();
  // The local caller loads; the shared file is what cannot be published as written.
  expect([...(await store.listWorkflows()).errors]).toEqual([]);
  const validation = await serializeValidation(store);
  expect(validation['@frames/leaky.connectors.json']).toEqual([
    '/connectors/leak/use/params/credential/@expr~1secret Shared definition "@frames/leaky.connectors.json" references machine-local dependency "@frames/.local/token.secret.json"',
  ]);
});
