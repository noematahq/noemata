import { expect, test } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';

const VIEW: FrameDefinition = {
  view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

const workflow = (title: string): WorkflowDefinition => ({
  title,
  enabled: true,
  schedule: false,
  execute: { steps: [{ '@expr/literal': 1 }] },
});

test('loads only the catalog files the filter selects', async () => {
  const fixture = await createFrameFixture({
    '@frames/services/index.frame.json': VIEW,
    '@frames/hosts/index.frame.json': VIEW,
    '@frames/services/a.workflows.json': { workflows: { a: workflow('A') } },
    '@frames/hosts/b.workflows.json': { workflows: { b: workflow('B') } },
    '@frames/hosts/team.connectors.json': {
      connectors: { page: { enabled: true, execute: { '@expr/log': { message: 'x' } } } },
    },
    '@frames/hosts/acceleration.resources.json': {
      resources: {
        pod: { enabled: true, column: { table: 'logs', expression: "Attributes['pod']" } },
      },
    },
  });
  const store = fixture.store();
  const [workflows, connectors, resources] = await Promise.all([
    store.listWorkflows({ paths: ['@frames/services/**'], owner: null }),
    store.listConnectors({ paths: null, owner: { frameId: 'services', scope: 'self' } }),
    store.listResources({ paths: null, owner: { frameId: 'hosts', scope: 'self' } }),
  ]);
  expect({
    workflows: workflows.entries.map((entry) => entry.ref),
    connectors: connectors.entries.map((entry) => entry.ref),
    resources: resources.entries.map((entry) => entry.ref),
    read: [...fixture.reads.keys()].filter((path) => !path.endsWith('.frame.json')).sort(),
  }).toEqual({
    workflows: ['@frames/services/a.workflows.json#a'],
    connectors: [],
    resources: ['@frames/hosts/acceleration.resources.json#pod'],
    read: ['@frames/hosts/acceleration.resources.json', '@frames/services/a.workflows.json'],
  });
});

test('loads only the catalog files in the given path set', async () => {
  const fixture = await createFrameFixture({
    '@frames/services/index.frame.json': VIEW,
    '@frames/services/a.workflows.json': { workflows: { a: workflow('A') } },
    '@frames/services/b.workflows.json': '{ not json',
    '@frames/services/team.connectors.json': '{ not json',
    '@frames/services/token.secret.json': '{ not json',
  });
  const store = fixture.store();
  const all = { paths: null, owner: null };
  const lifetime = new AbortController();
  const only = new Set(['@frames/services/a.workflows.json']);
  const [workflows, connectors, secrets] = await Promise.all([
    store.listWorkflows(all, 'all', only),
    store.listConnectors(all, only),
    store.listSecrets(all, lifetime.signal, only),
  ]);
  lifetime.abort();
  expect({
    workflows: workflows.entries.map((entry) => entry.ref),
    errors: [...workflows.errors.keys(), ...connectors.errors.keys(), ...secrets.errors.keys()],
  }).toEqual({ workflows: ['@frames/services/a.workflows.json#a'], errors: [] });
});

test('assigns a file in a + layer to the route above the layer', async () => {
  const resources = (name: string) => ({
    resources: {
      [name]: { enabled: false, column: { table: 'logs', expression: "Attributes['pod']" } },
    },
  });
  const fixture = await createFrameFixture({
    '@frames/index.frame.json': VIEW,
    '@frames/+/manage/resources/index.frame.json': {},
    '@frames/+/manage/resources/acceleration.resources.json': resources('root_layer'),
    '@frames/@clickhouse/index.frame.json': VIEW,
    '@frames/@clickhouse/+/detections/index.frame.json': {},
    '@frames/@clickhouse/+/detections/acceleration.resources.json': resources('pack_layer'),
  });
  const store = fixture.store();
  const owned = async (frameId: string) =>
    (await store.listResources({ paths: null, owner: { frameId, scope: 'self' } })).entries.map(
      (entry) => entry.ref,
    );
  expect({
    root: await owned(''),
    clickhouse: await owned('@clickhouse'),
    layer: await owned('@clickhouse/+/detections'),
  }).toEqual({
    root: ['@frames/+/manage/resources/acceleration.resources.json#root_layer'],
    clickhouse: ['@frames/@clickhouse/+/detections/acceleration.resources.json#pack_layer'],
    layer: [],
  });
});
