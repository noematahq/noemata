import { afterEach, assert, beforeEach, expect, it } from 'vitest';
import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import {
  diagnosticMessagesOf,
  serializeDiagnosticsById,
} from '../testing/serialize_diagnostics.ts';

it('pins reachable secret declarations and invalidates subsequent listings when they change', async () => {
  const path = '@frames/token.secret.json';
  const files = await createFrameFixture({
    [path]: { source: { env: { name: 'NOEMATA_SECRET_R1' } } },
    '@frames/actions.templates.json': {
      templates: {
        expressions: {
          send: {
            partial: {
              parameters: { type: 'object', properties: {} },
              template: {
                '@expr/http': {
                  url: 'https://example.com',
                  authentication: { bearer: { '@expr/secret': './token.secret.json' } },
                },
              },
            },
          },
          unused: {
            partial: {
              parameters: { type: 'object', properties: {} },
              template: { '@expr/secret': './missing.secret.json' },
            },
          },
        },
      },
    },
    '@frames/send.workflows.json': {
      workflows: {
        send: {
          title: 'Send',
          enabled: true,
          schedule: false,
          execute: {
            steps: [
              { '@expr/from_rows': [{ id: 1 }] },
              { '@expr/use': './actions.templates.json#send' },
            ],
          },
        },
      },
    },
  });
  const store = files.store();
  const before = await store.listWorkflows();
  expect([...before.errors.keys()]).toEqual([]);
  assert(before.entries[0]);
  expect(before.entries[0].resolved.definition.secret_sources).toEqual({
    [path]: { source: { env: { name: 'NOEMATA_SECRET_R1' } } },
  });
  await files.write(path, { source: { env: { name: 'NOEMATA_SECRET_R2' } } });
  const after = await store.listWorkflows();
  expect(await store.validateWorkflowFile('@frames/send.workflows.json')).toEqual([]);
  expect(after.entries[0]?.resolved.definition.secret_sources).toEqual({
    [path]: { source: { env: { name: 'NOEMATA_SECRET_R2' } } },
  });
  expect(before.entries[0].resolved.definition.secret_sources?.[path]?.source).toEqual({
    env: { name: 'NOEMATA_SECRET_R1' },
  });
});

it('reports missing declarations without caching a failed workflow resolution', async () => {
  const files = await createFrameFixture({
    '@frames/send.workflows.json': {
      workflows: {
        send: {
          title: 'Send',
          enabled: true,
          schedule: false,
          execute: { steps: [{ '@expr/secret': './token.secret.json' }] },
        },
      },
    },
  });
  const store = files.store();
  expect([...(await store.listWorkflows()).errors.keys()]).toEqual(['@frames/send.workflows.json']);
  await files.write('@frames/token.secret.json', {
    source: { env: { name: 'NOEMATA_SECRET_TOKEN' } },
  });
  expect((await store.listWorkflows()).entries).toHaveLength(1);
});

it.each(['direct', 'helper'] as const)(
  'loads a workflow whose supplied secret overrides a missing %s default',
  async (kind) => {
    const path = '@frames/actual.secret.json';
    const credentialParameter = {
      type: 'object' as const,
      properties: {},
      default:
        kind === 'direct'
          ? { '@expr/secret': './missing.secret.json' }
          : { '@expr/use': '#credential' },
    };
    const files = await createFrameFixture({
      [path]: { source: { env: { name: 'NOEMATA_SECRET_ACTUAL' } } },
      '@frames/actions.templates.json': {
        templates: {
          expressions: {
            credential: { reference: { '@expr/secret': './missing.secret.json' } },
            send: {
              partial: {
                parameters: {
                  type: 'object',
                  properties: {
                    credential: credentialParameter,
                  },
                },
                template: {
                  '@expr/http': {
                    url: 'https://example.com',
                    authentication: { bearer: { '@expr/get': 'credential' } },
                  },
                },
              },
            },
          },
        },
      },
      '@frames/send.workflows.json': {
        workflows: {
          send: {
            title: 'Send',
            enabled: true,
            schedule: false,
            execute: {
              steps: [
                { '@expr/from_rows': [{ id: 1 }] },
                {
                  '@expr/use': {
                    ref: './actions.templates.json#send',
                    params: { credential: { '@expr/secret': './actual.secret.json' } },
                  },
                },
              ],
            },
          },
        },
      },
    });
    const result = await files.store().listWorkflows();
    expect({
      errors: Object.fromEntries(result.errors),
      secrets: result.entries.map(({ resolved }) => resolved.definition.secret_sources),
    }).toEqual({
      errors: {},
      secrets: [{ [path]: { source: { env: { name: 'NOEMATA_SECRET_ACTUAL' } } } }],
    });
  },
);

it('pins connection dependencies from managed workflow overrides', async () => {
  const workflow = {
    title: 'Managed',
    enabled: true,
    schedule: false as const,
    use: './managed.templates.json#monitor',
  };
  const workflows = { monitor: workflow };
  const files = await createFrameFixture({
    '@frames/managed.workflows.json': { workflows },
    '@frames/managed.workflows.overrides.json': {
      workflows: {
        monitor: {
          then: {
            notify: {
              '@expr/pipeline': { steps: [{ '@expr/use': './actions.templates.json#send' }] },
            },
          },
        },
      },
    },
    '@frames/managed.templates.json': {
      templates: {
        workflows: {
          monitor: { reference: { execute: { steps: [{ '@expr/from_rows': [{ id: 1 }] }] } } },
        },
      },
    },
    '@frames/actions.templates.json': {
      templates: {
        expressions: {
          send: {
            reference: {
              '@expr/http': {
                url: 'https://example.com',
                authentication: {
                  bearer: { '@expr/secret': './token.secret.json' },
                },
              },
            },
          },
        },
      },
    },
    '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
  });
  const result = await files.store().listWorkflows();
  expect(Object.fromEntries(result.errors)).toEqual({});
  expect(
    result.entries.map(({ resolved }) => ({
      then: resolved.definition.then,
      sources: resolved.definition.template_sources?.map(({ file_id }) => file_id).sort(),
      secrets: resolved.definition.secret_sources,
    })),
  ).toEqual([
    {
      then: {
        notify: {
          '@expr/pipeline': { steps: [{ '@expr/use': '@frames/actions.templates.json#send' }] },
        },
      },
      sources: ['@frames/actions.templates.json', '@frames/managed.templates.json'],
      secrets: {
        '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
      },
    },
  ]);
});

it('pins secrets from workflow-local connection templates on a managed workflow', async () => {
  const files = await createFrameFixture({
    '@frames/local.workflows.json': {
      workflows: {
        monitor: {
          title: 'Local',
          enabled: true,
          schedule: false,
          use: './managed.templates.json#monitor',
          then: '#send',
        },
      },
      templates: {
        expressions: {
          send: {
            reference: {
              '@expr/http': {
                url: 'https://example.com',
                authentication: { bearer: { '@expr/secret': './token.secret.json' } },
              },
            },
          },
        },
      },
    },
    '@frames/managed.templates.json': {
      templates: {
        workflows: {
          monitor: { reference: { execute: { steps: [{ '@expr/from_rows': [{}] }] } } },
        },
      },
    },
    '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
  });
  const result = await files.store().listWorkflows();
  expect(Object.fromEntries(result.errors)).toEqual({});
  expect(result.entries.map(({ resolved }) => resolved.definition.secret_sources)).toEqual([
    { '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } } },
  ]);
});

it('keeps detectors available when a connection secret is missing and pins it after repair', async () => {
  const files = await createFrameFixture({
    '@frames/monitor.workflows.json': {
      workflows: {
        monitor: {
          title: 'Monitor',
          enabled: true,
          schedule: false,
          execute: {
            threshold: {
              from: 'readings',
              value: 'value',
              emit: false,
              alert: { levels: { warning: { above: 1 } }, emit: false },
              then: {
                notify: { ref: './actions.templates.json#send' },
              },
            },
          },
        },
      },
    },
    '@frames/actions.templates.json': {
      templates: {
        expressions: {
          send: {
            reference: {
              '@expr/http': {
                url: 'https://example.com',
                authentication: {
                  bearer: { '@expr/secret': './missing.secret.json' },
                },
              },
            },
          },
        },
      },
    },
  });
  const store = files.store();
  const before = await store.listWorkflows();
  expect({ errors: Object.fromEntries(before.errors), entries: before.entries.length }).toEqual({
    errors: {},
    entries: 1,
  });
  expect(before.entries[0]?.resolved.definition.secret_sources).toBeUndefined();
  expect(
    (await store.validateWorkflowFile('@frames/monitor.workflows.json')).map((error) => error.name),
  ).toEqual(['WorkflowSecretReferenceError']);
  expect(
    await store.validateWorkflowFile('@frames/monitor.workflows.json', { purpose: 'execution' }),
  ).toEqual([]);
  expect(serializeDiagnosticsById((await store.validateAll()).diagnostics.errors)).toEqual({
    '@frames/monitor.workflows.json': [
      expect.stringContaining('cannot load secret declaration "@frames/missing.secret.json"'),
    ],
  });
  await files.write('@frames/missing.secret.json', {
    source: { env: { name: 'NOEMATA_SECRET_TOKEN' } },
  });
  const after = await store.listWorkflows();
  expect(await store.validateWorkflowFile('@frames/monitor.workflows.json')).toEqual([]);
  expect(after.entries[0]?.resolved.definition.secret_sources).toEqual({
    '@frames/missing.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
  });
});

it.each([
  { workflowLocal: true, secretLocal: true, allowed: true },
  { workflowLocal: true, secretLocal: false, allowed: true },
  { workflowLocal: false, secretLocal: false, allowed: true },
  { workflowLocal: false, secretLocal: true, allowed: false },
])('enforces workflow secret scope: %j', async ({ workflowLocal, secretLocal, allowed }) => {
  const workflowPath = `@frames/${workflowLocal ? '.local/' : ''}send.workflows.json`;
  const secretPath = `@frames/${secretLocal ? '.local/' : ''}token.secret.json`;
  const definition = { source: { managed: { revision: 'r1' } } };
  const files = await createFrameFixture({
    [secretPath]: definition,
    [workflowPath]: {
      workflows: {
        send: {
          title: 'Send',
          enabled: true,
          schedule: false,
          execute: { steps: [{ '@expr/secret': secretPath }] },
        },
      },
    },
  });
  const result = await files.store().listWorkflows();
  expect({
    errors: [...result.errors.keys()],
    secrets: result.entries.map(({ resolved }) => resolved.definition.secret_sources),
  }).toEqual(
    allowed
      ? { errors: [], secrets: [{ [secretPath]: definition }] }
      : { errors: [workflowPath], secrets: [] },
  );
});

it.each(['missing', 'invalid', 'local'] as const)(
  'reports %s branch secret declarations during validation without disabling execution',
  async (kind) => {
    const secretPath =
      kind === 'local' ? '@frames/.local/token.secret.json' : '@frames/token.secret.json';
    const files = await createFrameFixture({
      ...(kind === 'missing'
        ? {}
        : {
            [secretPath]:
              kind === 'invalid'
                ? { source: { managed: {} } }
                : { source: { managed: { revision: 'r1' } } },
          }),
      '@frames/monitor.workflows.json': {
        workflows: {
          monitor: {
            title: 'Monitor',
            enabled: true,
            schedule: false,
            execute: { steps: [{ '@expr/from_rows': [{ value: 1 }] }] },
            then: {
              '@expr/http': {
                url: 'https://example.com',
                authentication: { bearer: { '@expr/secret': secretPath } },
              },
            },
          },
        },
      },
    });
    const store = files.store();
    const validation = await store.validateWorkflowFile('@frames/monitor.workflows.json');
    // The branch declaration fails to load. A shared file naming a local path is
    // also invalid as a file, which blocks execution like any local reference.
    const fileIssue = kind === 'local' ? ['FrameValidationError'] : [];
    expect(validation.map((error) => error.name)).toEqual([
      'WorkflowSecretReferenceError',
      ...fileIssue,
    ]);
    expect(validation[0]?.message).toContain(secretPath);
    expect(
      diagnosticMessagesOf(
        (await store.validateAll()).diagnostics.errors,
        '@frames/monitor.workflows.json',
      ),
    ).toEqual([
      expect.stringContaining(`cannot load secret declaration "${secretPath}"`),
      ...(kind === 'local' ? [expect.stringContaining('machine-local dependency')] : []),
    ]);
    expect((await store.listWorkflows()).entries).toHaveLength(1);
    expect(
      (
        await store.validateWorkflowFile('@frames/monitor.workflows.json', {
          purpose: 'execution',
        })
      ).map((error) => error.name),
    ).toEqual(fileIssue);
  },
);

it('validates branch declarations in frame-hosted workflows without reading credential values', async () => {
  const files = await createFrameFixture({
    '@frames/monitor/index.frame.json': {
      view: { tables: {} },
    },
    '@frames/monitor/index.workflows.json': {
      workflows: {
        monitor: {
          title: 'Monitor',
          enabled: true,
          schedule: false,
          execute: { steps: [{ '@expr/from_rows': [{ value: 1 }] }] },
          then: { '@expr/secret': './token.secret.json' },
        },
      },
    },
  });
  const store = files.store();
  expect(serializeDiagnosticsById((await store.validateAll()).diagnostics.errors)).toEqual({
    '@frames/monitor/index.workflows.json': [
      expect.stringContaining('cannot load secret declaration "@frames/monitor/token.secret.json"'),
    ],
  });
  await files.write('@frames/monitor/token.secret.json', {
    source: { managed: { revision: 'not-stored' } },
  });
  expect(await store.validateWorkflowFile('@frames/monitor/index.workflows.json')).toEqual([]);
  expect((await store.validateAll()).diagnostics.errors).toEqual([]);
});

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

const DECLARATIONS = {
  '@frames/slack.secret.json': { source: { managed: { revision: 'r2' } } },
  '@frames/github.secret.json': { source: { env: { name: 'NOEMATA_SECRET_GITHUB' } } },
};

it('lists every declaration as unavailable without a credential client', async () => {
  const store = (await createFrameFixture(DECLARATIONS)).store();
  const { entries } = await store.listSecrets(ALL_CATALOG_FILES, lifetime.signal);
  expect(entries.map((entry) => [entry.path, entry.status])).toEqual([
    ['@frames/github.secret.json', 'unavailable'],
    ['@frames/slack.secret.json', 'unavailable'],
  ]);
});

it('shares one status read between listings of the same declarations at the same time', async () => {
  let calls = 0;
  const store = (await createFrameFixture(DECLARATIONS)).store({
    credentials: statusCredentialClient(async (references) => {
      calls += 1;
      return references.map(() => 'available');
    }),
  });
  await Promise.all([
    store.listSecrets(ALL_CATALOG_FILES, lifetime.signal),
    store.listSecrets(ALL_CATALOG_FILES, lifetime.signal),
  ]);
  await store.listSecrets(ALL_CATALOG_FILES, lifetime.signal);
  expect(calls).toBe(2);
});

it('keeps a shared status read for the listings that still wait for it', async () => {
  let read: AbortSignal | null = null;
  let resolve: (statuses: CredentialAvailability[]) => void = () => {};
  const store = (await createFrameFixture(DECLARATIONS)).store({
    credentials: statusCredentialClient((references, signal) => {
      read = signal;
      return new Promise((done) => {
        resolve = () => done(references.map(() => 'available'));
      });
    }),
  });
  const [first, second] = [new AbortController(), new AbortController()];
  const listings = [first, second].map((listing) =>
    store.listSecrets(ALL_CATALOG_FILES, listing.signal),
  );
  await expect.poll(() => read).not.toBeNull();
  first.abort();
  await expect(listings[0]).rejects.toThrow(/abort/i);
  expect(read!.aborted).toBe(false);
  resolve([]);
  expect((await listings[1]!).entries.map((entry) => entry.status)).toContain('available');

  read = null;
  const third = new AbortController();
  const cancelled = store.listSecrets(ALL_CATALOG_FILES, third.signal);
  await expect.poll(() => read).not.toBeNull();
  third.abort();
  await expect(cancelled).rejects.toThrow(/abort/i);
  expect(read!.aborted).toBe(true);
});

it('starts no status read for a listing cancelled while its declarations load', async () => {
  let calls = 0;
  const store = (await createFrameFixture(DECLARATIONS)).store({
    // Rejects once its signal aborts, as the HTTP and coordinator readers do.
    credentials: statusCredentialClient(async (references, signal) => {
      calls += 1;
      await Promise.resolve();
      signal.throwIfAborted();
      return references.map(() => 'available');
    }),
  });
  const listing = new AbortController();
  const listed = store.listSecrets(ALL_CATALOG_FILES, listing.signal);
  listing.abort();
  await expect(listed).rejects.toThrow(/abort/i);
  expect(calls).toBe(0);
});
