import { expect, it } from 'vitest';
import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { connectorTemplateDependencies, executionConnectors } from './workflow_connector_calls.ts';

const connector = (execute: PinnedConnector['execute']): PinnedConnector => ({
  path: '@frames/team.connectors.json',
  source_path: '@frames/team.connectors.json',
  enabled: true,
  parameters: { type: 'object', properties: {} },
  params: {},
  execute,
});

const definition: WorkflowDefinition = {
  title: 'Send',
  enabled: true,
  schedule: false,
  execute: {
    steps: [{ '@expr/from_rows': [{}] }, { '@expr/use': '@frames/helpers.templates.json#notify' }],
  },
  then: { '@expr/connect': '@frames/team.connectors.json#branch' },
  template_sources: [
    {
      file_id: '@frames/helpers.templates.json',
      templates: {
        expressions: {
          notify: { reference: { '@expr/connect': '@frames/team.connectors.json#a' } },
          record: { reference: { '@expr/log': { message: 'recorded' } } },
        },
      },
    },
  ],
  connector_sources: {
    '@frames/team.connectors.json#a': connector({
      '@expr/connect': '@frames/team.connectors.json#b',
    }),
    '@frames/team.connectors.json#b': connector({
      '@expr/use': '@frames/helpers.templates.json#record',
    }),
    '@frames/team.connectors.json#branch': connector({ '@expr/log': { message: 'branch' } }),
  },
};

it('reaches connectors through helper templates and connector bodies, excluding branches', () => {
  expect(Object.keys(executionConnectors(definition, '@frames/send.workflows.json') ?? {})).toEqual(
    ['@frames/team.connectors.json#a', '@frames/team.connectors.json#b'],
  );
});

it('lists the helper templates execution connectors reach, for the workflow hash', () => {
  const connectors = executionConnectors(definition, '@frames/send.workflows.json');
  expect(Object.keys(connectorTemplateDependencies(definition, connectors))).toEqual([
    '@frames/helpers.templates.json#/expr/record',
  ]);
});
