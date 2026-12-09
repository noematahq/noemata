import { describe, expect, it } from 'vitest';
import type { ConnectorCatalogRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type { CreateResult } from '@noemata/frames-schema/commands/create_specs.ts';
import { COMMAND_REPORTS } from './command_reports.ts';

const FILE = {
  Name: 'team',
  Path: '@frames/team.connectors.json',
  FrameId: null,
  Route: null,
  OwnerFrameId: '',
  Local: false,
} as const;

const LISTED: ConnectorCatalogRow = {
  ...FILE,
  Ref: '@frames/team.connectors.json#slack',
  Enabled: true,
  Change: null,
  Template: null,
  Description: null,
  Error: null,
};

const BROKEN: ConnectorCatalogRow = {
  ...FILE,
  Ref: '@frames/team.connectors.json',
  Enabled: null,
  Change: null,
  Template: null,
  Description: null,
  Error: 'Unexpected token',
};

const CREATED: CreateResult = {
  path: '@frames/.local/alerts.workflows.json',
  name: 'bursts',
  pointer: '/workflows/bursts',
  entry: { use: '@frames/rules.templates.json#burst', enabled: true },
  created_file: true,
  written: true,
  applies: 'now',
};

const ref = '@frames/alerts.workflows.json#slow';
const enabled = { path: '@frames/alerts.workflows.json', pointer: '/workflows/slow/enabled' };

describe('COMMAND_REPORTS', () => {
  it('reports each command from its arguments and result', () => {
    expect({
      listed: COMMAND_REPORTS['connector/list']({ args: {}, result: { entries: [LISTED] } }),
      listedWithErrors: COMMAND_REPORTS['connector/list']({
        args: {},
        result: { entries: [LISTED, BROKEN] },
      }),
      unchanged: COMMAND_REPORTS['workflow/enable']({
        args: { ref },
        result: { ...enabled, changed: false, applies: 'now' },
      }),
      disabled: COMMAND_REPORTS['workflow/disable']({
        args: { ref },
        result: { ...enabled, changed: true, applies: 'on_publish' },
      }),
      created: COMMAND_REPORTS['workflow/create']({
        args: { path: CREATED.path },
        result: CREATED,
      }),
      planned: COMMAND_REPORTS['resource/create']({
        args: { path: CREATED.path },
        result: { ...CREATED, written: false },
      }),
      managedSecret: COMMAND_REPORTS['secret/create']({
        args: { path: '@frames/slack.secret.json' },
        result: {
          path: '@frames/slack.secret.json',
          declaration: { source: { managed: { revision: 'r1' } } },
          written: true,
        },
      }),
    }).toEqual({
      listed: { summary: 'Found 1 connector.', exitCode: 0 },
      listedWithErrors: { summary: 'Found 1 connector. 1 row has errors.', exitCode: 1 },
      unchanged: { summary: `"${ref}" is already enabled.`, exitCode: 0 },
      disabled: {
        summary: `Disabled "${ref}" in "@frames/alerts.workflows.json". The change applies on publish.`,
        exitCode: 0,
      },
      created: {
        summary:
          'Added "bursts" to "@frames/.local/alerts.workflows.json", which the command created. The entry applies now.',
        exitCode: 0,
      },
      planned: {
        summary: `Would add "bursts" to "@frames/.local/alerts.workflows.json":\n${JSON.stringify(CREATED.entry, null, 2)}`,
        exitCode: 0,
      },
      managedSecret: {
        summary:
          'Wrote "@frames/slack.secret.json". Store its value with `noemata secret set @frames/slack.secret.json`.',
        exitCode: 0,
      },
    });
  });
});
