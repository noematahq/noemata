import { describe, expect, test } from 'vitest';
import { exprCommandSchema } from '@noemata/frames-schema/blocks/nodes/expressions/command/command_schema.ts';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';

describe('@expr/command schema', () => {
  const validator = blocksDocument.toValidator({ root: exprCommandSchema });
  const accepts = (value: unknown) => validator.validate(value).valid;

  test.each([
    ['a list command without options', { '@expr/command': { 'workflow/list': {} } }],
    [
      'literal options',
      { '@expr/command': { 'resource/list': { paths: ['@frames/**'], subtree: true } } },
    ],
    [
      'an expression as an option value',
      { '@expr/command': { 'connector/list': { owner: { '@expr/get_context': 'owner' } } } },
    ],
    [
      'an analyze command with literal refs and expression demands and executions',
      {
        '@expr/command': {
          'resource/analyze': {
            resource_refs: ['@frames/a.resources.json#red'],
            demands: { '@expr/get_context': 'demands' },
            executions: { '@expr/get_context': 'executions' },
            include_disabled: false,
            revision: { pinned: { id: 'r1' } },
          },
        },
      },
    ],
    [
      'a revision option',
      { '@expr/command': { 'workflow/list': { revision: { pinned: { id: 'r1' } } } } },
    ],
    [
      'a disable command with a literal ref',
      { '@expr/command': { 'workflow/disable': { ref: '@frames/a.workflows.json#a' } } },
    ],
    [
      'an enable command with an expression ref',
      { '@expr/command': { 'resource/enable': { ref: { '@expr/get_context': 'ref' } } } },
    ],
    [
      'a create command with literal and expression options',
      {
        '@expr/command': {
          'workflow/create': {
            path: '@frames/mine/alerts.workflows.json',
            name: { '@expr/get_context': 'name' },
            template: '@frames/mine/rules.templates.json#burst',
            params: { '@expr/get_context': 'values' },
            title: 'Bursts',
            schedule: { every: '5m' },
            dry_run: true,
          },
        },
      },
    ],
  ])('accepts %s', (_desc, value) => {
    expect(accepts(value)).toBe(true);
  });

  test.each([
    ['a command that is not registered', { '@expr/command': { 'secret/list': {} } }],
    ['an enable command without its ref', { '@expr/command': { 'connector/enable': {} } }],
    [
      'a create command without its path',
      { '@expr/command': { 'connector/create': { name: 'x' } } },
    ],
    [
      'a title on a connector create',
      { '@expr/command': { 'connector/create': { path: 'a.connectors.json', title: 'x' } } },
    ],
    [
      'a secret create with a bad env name',
      { '@expr/command': { 'secret/create': { path: 'a.secret.json', env: 'TOKEN' } } },
    ],
    ['two commands', { '@expr/command': { 'workflow/list': {}, 'resource/list': {} } }],
    ['an unknown option', { '@expr/command': { 'workflow/list': { ref: 'a' } } }],
    ['a literal of the wrong type', { '@expr/command': { 'workflow/list': { subtree: 'yes' } } }],
    [
      'the previous command-and-args input shape',
      { '@expr/command': { command: 'workflow/list' } },
    ],
  ])('rejects %s', (_desc, value) => {
    expect(accepts(value)).toBe(false);
  });
});
