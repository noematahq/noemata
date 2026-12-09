import { assert, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { workflowsDocumentKind } from './workflows_document_kind.ts';
import { workflowSecretPaths } from './workflow_secret_paths.ts';

it('ignores literal data while collecting references in ordinary nested expression data', () => {
  expect(
    workflowSecretPaths(
      {
        enabled: true,
        title: 'Test',
        schedule: false,
        execute: {
          steps: [
            {
              '@expr/resolve': {
                literal: {
                  '@expr/literal': { '@expr/secret': '@frames/ignored.secret.json' },
                },
                credential: { '@expr/secret': '@frames/token.secret.json' },
              },
            },
          ],
        },
      },
      '@frames/test.workflows.json',
    ),
  ).toEqual(['@frames/token.secret.json']);
});

it('ignores template references in literal parameter defaults', () => {
  const credentialParameter = {
    type: 'object' as const,
    properties: {},
    default: { '@expr/use': '@frames/helpers.templates.json#token' },
  };

  expect(
    workflowSecretPaths(
      {
        enabled: true,
        title: 'Test',
        schedule: false,
        execute: { steps: [{ '@expr/use': '@frames/helpers.templates.json#outer' }] },
        template_sources: [
          {
            file_id: '@frames/helpers.templates.json',
            templates: {
              expressions: {
                outer: {
                  partial: {
                    parameters: {
                      type: 'object',
                      properties: {
                        credential: credentialParameter,
                      },
                    },
                    template: { '@expr/get': 'credential' },
                  },
                },
                token: { reference: { '@expr/secret': '@frames/token.secret.json' } },
              },
            },
          },
        ],
      },
      '@frames/test.workflows.json',
    ),
  ).toEqual([]);
});

it('uses materialized indexes for both helper discovery and secret collection', () => {
  const workflow = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({
      workflows: {
        test: {
          enabled: true,
          title: 'Test',
          schedule: false,
          execute: { steps: [{ '@expr/use': './helpers.templates.json#token' }] },
        },
      },
    }),
    { path: '@frames/test.workflows.json', cached: testInterning.cached },
  );
  const templates = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: {
        expressions: {
          token: { reference: { '@expr/secret': './token.secret.json' } },
        },
      },
    }),
    { path: '@frames/helpers.templates.json', cached: testInterning.cached },
  );
  const definition = workflow.definition.workflows.test;
  assert(!('use' in definition));
  const entries = vi.spyOn(Object, 'entries');
  try {
    expect(
      workflowSecretPaths(
        {
          ...definition,
          schedule: false,
          template_sources: [
            { file_id: templates.path, templates: templates.definition.templates },
          ],
        },
        workflow.path,
      ),
    ).toEqual(['@frames/token.secret.json']);
    const inspected = entries.mock.calls.map(([value]) => value);
    expect(inspected).not.toContain(definition.execute);
    expect(inspected).not.toContain(templates.definition.templates);
    expect(inspected).not.toContain(templates.definition.templates?.expressions?.token);
  } finally {
    entries.mockRestore();
  }
});

it('collects secrets from helper templates a pinned connector body uses', () => {
  const definition: WorkflowDefinition = {
    title: 'Send',
    enabled: true,
    schedule: false,
    execute: {
      steps: [{ '@expr/from_rows': [{}] }, { '@expr/connect': '@frames/team.connectors.json#ops' }],
    },
    template_sources: [
      {
        file_id: '@frames/helpers.templates.json',
        templates: {
          expressions: {
            send: {
              reference: {
                '@expr/http': {
                  url: 'https://example.com',
                  authentication: { bearer: { '@expr/secret': '@frames/token.secret.json' } },
                },
              },
            },
          },
        },
      },
    ],
    connector_sources: {
      '@frames/team.connectors.json#ops': {
        path: '@frames/team.connectors.json',
        source_path: '@frames/team.connectors.json',
        enabled: true,
        parameters: { type: 'object', properties: {} },
        params: {},
        execute: { '@expr/use': '@frames/helpers.templates.json#send' },
      },
    },
  };
  expect(workflowSecretPaths(definition, '@frames/send.workflows.json')).toEqual([
    '@frames/token.secret.json',
  ]);
  expect(workflowSecretPaths(definition, '@frames/send.workflows.json', 'execution')).toEqual([
    '@frames/token.secret.json',
  ]);
});
