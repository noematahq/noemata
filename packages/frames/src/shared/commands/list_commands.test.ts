import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CommandLogLevel } from '@noemata/commands/command_io.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ListOptions } from '@noemata/frames-schema/commands/list_specs.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { listConnectors, listResources, listWorkflows } from './list_commands.ts';

const LOGS: FrameDefinition = {
  view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

const FILES: Record<string, FrameFixtureFile> = {
  '@frames/logs/index.frame.json': LOGS,
  '@frames/logs/acceleration.resources.json': {
    resources: {
      pod_name: {
        enabled: true,
        column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
      },
      by_pod: {
        enabled: false,
        projection: { table: 'logs', order_by: ['pod_name'], async: true },
      },
    },
  },
  '@frames/alerts.workflows.json': {
    workflows: {
      slow: {
        title: 'Slow requests',
        description: 'Reports slow requests.',
        enabled: true,
        schedule: false,
        execute: { steps: [{ '@expr/from_rows': [{ id: 1 }] }] },
      },
      paused: {
        title: 'Paused',
        enabled: false,
        schedule: false,
        execute: { steps: [{ '@expr/from_rows': [{ id: 1 }] }] },
      },
    },
  },
  '@frames/broken.workflows.json': '{ "workflows": ',
  '@frames/.local/team.connectors.json': {
    connectors: {
      log: {
        enabled: true,
        description: 'Logs the result.',
        execute: { '@expr/log': { message: 'sent' } },
      },
      missing: { enabled: true, use: { ref: './absent.templates.json#post' } },
    },
  },
};

let lifetime: AbortController;
let logs: [CommandLogLevel, string][];

beforeEach(() => {
  lifetime = new AbortController();
  logs = [];
});
afterEach(() => lifetime.abort());

async function run(
  name: 'workflow/list' | 'resource/list' | 'connector/list',
  args: ListOptions = {},
) {
  const fixture = await createFrameFixture(FILES);
  const store = fixture.store();
  const io = createNonInteractiveCommandIO(
    {
      ...SILENT_COMMAND_OUTPUT,
      log: (level, message) => logs.push([level, message]),
    },
    lifetime.signal,
  );
  const list = {
    'workflow/list': listWorkflows,
    'resource/list': listResources,
    'connector/list': listConnectors,
  }[name];
  const outcome = await list(store, { args, io, signal: lifetime.signal });
  return { outcome, logs };
}

it('lists workflows, disabled ones included, and fails with a row for a file that cannot be loaded', async () => {
  expect(await run('workflow/list')).toEqual({
    outcome: {
      entries: [
        {
          Ref: '@frames/alerts.workflows.json#paused',
          Name: 'paused',
          Path: '@frames/alerts.workflows.json',
          FrameId: null,
          Route: null,
          OwnerFrameId: '',
          Local: false,
          Error: null,
          Enabled: false,
          Change: null,
          Title: 'Paused',
          Description: null,
          GuideBlock: null,
          Kind: 'pipeline',
          Detection: false,
          ObservedRoute: null,
          Stateful: false,
          Scheduled: false,
          Schedule: 'off',
          IntervalMs: null,
          Definition: expect.objectContaining({ title: 'Paused' }),
        },
        {
          Ref: '@frames/alerts.workflows.json#slow',
          Name: 'slow',
          Path: '@frames/alerts.workflows.json',
          FrameId: null,
          Route: null,
          OwnerFrameId: '',
          Local: false,
          Error: null,
          Enabled: true,
          Change: null,
          Title: 'Slow requests',
          Description: 'Reports slow requests.',
          GuideBlock: null,
          Kind: 'pipeline',
          Detection: false,
          ObservedRoute: null,
          Stateful: false,
          Scheduled: false,
          Schedule: 'off',
          IntervalMs: null,
          Definition: expect.objectContaining({ title: 'Slow requests' }),
        },
        {
          Ref: '@frames/broken.workflows.json',
          Name: 'broken',
          Path: '@frames/broken.workflows.json',
          FrameId: null,
          Route: null,
          OwnerFrameId: '',
          Local: false,
          Enabled: null,
          Change: null,
          Title: null,
          Description: null,
          GuideBlock: null,
          Kind: null,
          Detection: null,
          ObservedRoute: null,
          Stateful: null,
          Scheduled: null,
          Schedule: null,
          IntervalMs: null,
          Definition: null,
          Error: expect.any(String),
        },
      ],
    },
    logs: [
      ['info', 'disabled  @frames/alerts.workflows.json#paused  Paused'],
      ['info', 'enabled   @frames/alerts.workflows.json#slow    Slow requests'],
      ['error', expect.stringMatching(/^@frames\/broken\.workflows\.json: /)],
    ],
  });
});

it('lists resources with their kind and table', async () => {
  expect(await run('resource/list')).toEqual({
    outcome: {
      entries: [
        {
          Ref: '@frames/logs/acceleration.resources.json#by_pod',
          Name: 'by_pod',
          Path: '@frames/logs/acceleration.resources.json',
          FrameId: 'logs',
          Route: 'logs',
          OwnerFrameId: 'logs',
          Local: false,
          Error: null,
          Enabled: false,
          Change: null,
          Kind: 'projection',
          Table: 'logs',
          Binding: 'logs#logs',
          Async: true,
          Importers: ['logs'],
          Definition: {
            enabled: false,
            projection: { order_by: ['pod_name'], table: 'logs', async: true },
          },
        },
        {
          Ref: '@frames/logs/acceleration.resources.json#pod_name',
          Name: 'pod_name',
          Path: '@frames/logs/acceleration.resources.json',
          FrameId: 'logs',
          Route: 'logs',
          OwnerFrameId: 'logs',
          Local: false,
          Error: null,
          Enabled: true,
          Change: null,
          Kind: 'column',
          Table: 'logs',
          Binding: 'logs#logs',
          Async: false,
          Importers: ['logs'],
          Definition: {
            enabled: true,
            column: { expression: "ResourceAttributes['k8s.pod.name']", table: 'logs' },
          },
        },
      ],
    },
    logs: [
      ['info', 'disabled  @frames/logs/acceleration.resources.json#by_pod    projection on logs'],
      ['info', 'enabled   @frames/logs/acceleration.resources.json#pod_name  column on logs'],
    ],
  });
});

it('lists connectors with a row for an entry whose template is missing', async () => {
  expect(await run('connector/list')).toEqual({
    outcome: {
      entries: [
        {
          Ref: '@frames/.local/team.connectors.json#log',
          Name: 'log',
          Path: '@frames/.local/team.connectors.json',
          FrameId: null,
          Route: null,
          OwnerFrameId: '',
          Local: true,
          Error: null,
          Enabled: true,
          Change: null,
          Template: null,
          Description: 'Logs the result.',
        },
        {
          Ref: '@frames/.local/team.connectors.json#missing',
          Name: 'missing',
          Path: '@frames/.local/team.connectors.json',
          FrameId: null,
          Route: null,
          OwnerFrameId: '',
          Local: true,
          Enabled: null,
          Change: null,
          Template: null,
          Description: null,
          Error: expect.any(String),
        },
      ],
    },
    logs: [
      ['info', 'enabled  @frames/.local/team.connectors.json#log  inline'],
      ['error', expect.stringMatching(/^@frames\/\.local\/team\.connectors\.json#missing: /)],
    ],
  });
});

it('lists only the files that the path and owner options select', async () => {
  const names = async (args: ListOptions) => {
    const { outcome } = await run('resource/list', args);
    return outcome.entries.map((entry) => entry.Name);
  };
  expect({
    paths: await names({ paths: ['@frames/logs/**'] }),
    excluded: await names({ paths: ['!@frames/logs/**'] }),
    owner: await names({ owner: 'logs' }),
    otherOwner: await names({ owner: 'traces' }),
    subtree: await names({ owner: '', subtree: true }),
  }).toEqual({
    paths: ['by_pod', 'pod_name'],
    excluded: [],
    owner: ['by_pod', 'pod_name'],
    otherOwner: [],
    subtree: ['by_pod', 'pod_name'],
  });
});

it('rejects --subtree without --owner', async () => {
  await expect(run('resource/list', { subtree: true })).rejects.toThrow(
    '--subtree requires --owner',
  );
});
