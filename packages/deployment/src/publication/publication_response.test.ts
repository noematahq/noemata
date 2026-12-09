import { expect, it } from 'vitest';
import type {
  DraftStatusResponse,
  PreviewResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { previewReport, statusReport } from './publication_response.ts';

const PREVIEW: PreviewResponse = {
  served: { id: 'base', generation: 0 },
  objects: {
    workflows: [],
    resources: [],
    connectors: [],
    secrets: [
      {
        ref: '@frames/a.secret.json',
        path: '@frames/a.secret.json',
        name: 'a',
        kind: 'added',
        served_key: null,
        proposed_key: 'k',
        definitions: null,
        changed_by: ['@frames/a.secret.json'],
      },
    ],
  },
  unresolved: [],
  issues: [],
  tables: null,
};

const STATUS: DraftStatusResponse = {
  revision: { id: 'base', generation: 0 },
  changes: [{ path: '@frames/a.md', draft: 'h1', revision: 'h0', kind: 'modified' }],
  conflicts: [],
  local: [],
  behind: [],
  required_version_bump: null,
};

it('reports the object changes of a preview and fails for a validation error or a refused table', () => {
  expect({
    valid: previewReport(PREVIEW),
    skipped: previewReport({ ...PREVIEW, issues: null }),
    invalid: previewReport({
      ...PREVIEW,
      issues: [
        {
          target: '@frames/a.secret.json',
          path: '@frames/a.secret.json',
          severity: 'error',
          message: 'Invalid source',
          pointer: null,
          state: null,
        },
      ],
    }),
    refused: previewReport({
      ...PREVIEW,
      tables: {
        refusals: [
          {
            resource: '@frames/tables.resources.json#events',
            table: 'default.events',
            reason: 'the deployment "staging" owns the table.',
          },
        ],
        notices: [],
        steps: [],
        adoptions: [],
        releases: [],
      },
    }),
  }).toEqual({
    refused: {
      summary:
        'Preview contains 1 object change(s). A publication is refused for 1 table declaration(s). Nothing was published.',
      exitCode: 1,
    },
    valid: { summary: 'Preview contains 1 object change(s). Nothing was published.', exitCode: 0 },
    skipped: {
      summary:
        'Preview contains 1 object change(s). Validation was skipped. Nothing was published.',
      exitCode: 0,
    },
    invalid: {
      summary:
        'Preview contains 1 object change(s). Validation found 1 error(s). Nothing was published.',
      exitCode: 1,
    },
  });
});

it('reports the changed files of a draft and fails when it has conflicts', () => {
  expect({
    clean: statusReport(STATUS),
    conflicted: statusReport({
      ...STATUS,
      conflicts: [{ path: '@frames/b.md', draft: 'h2', revision: 'h3', kind: 'both-edited' }],
    }),
  }).toEqual({
    clean: { summary: 'The draft changes 1 file(s).', exitCode: 0 },
    conflicted: {
      summary: 'The draft changes 1 file(s) and has 1 conflict(s); resolve them before publishing.',
      exitCode: 1,
    },
  });
});
