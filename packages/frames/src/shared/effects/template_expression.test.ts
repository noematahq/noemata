import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  expressionSchema,
  expressionOperatorSchema,
} from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import {
  secretDefinitionSchema,
  secretInputSchema,
} from '@noemata/frames-schema/secrets/secret_definition.ts';
import { workflowsFileDefinitionSchema } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { templatesFileDefinitionSchema } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import { exprHTTPOperatorSchema } from '@noemata/frames-schema/effects/http_schema.ts';
import { exprAssertOperatorSchema } from '@noemata/frames-schema/effects/assert_schema.ts';
import { templateExpressionSchema } from '@noemata/frames-schema/effects/template_expression.ts';
import { lowerThen } from '@noemata/frames-schema/workflows/workflow_then.ts';
import { effectOperatorSchema } from '@noemata/frames-schema/effects/effect_operator.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { createExpressionRegistry } from '../blocks/registry/create_expression_registry.ts';

const expressions = createValidatorFromSchema(templateExpressionSchema);
const secrets = createValidatorFromSchema(secretDefinitionSchema);
const secretInput = createValidatorFromSchema(secretInputSchema);
const workflows = createValidatorFromSchema(workflowsFileDefinitionSchema);
const credential = { '@expr/secret': './token.secret.json' };
const from = { '@expr/from_rows': [{}] };
const request = { url: 'https://example.com', authentication: { bearer: credential } };
function accepts(value: unknown): boolean {
  return expressions.validate(value).valid;
}

describe('connector effect schemas', () => {
  it.each([
    ['@expr/log', { message: 'Completed' }],
    ['@expr/emit', { log: {} }],
    ['@expr/http', request],
    ['@expr/assert', { error: 'error_message' }],
    ['@expr/agent_session', { claude_code: { prompt: 'Investigate the alert.' } }],
  ])('uses the same standalone and operator forms for %s', (id, props) => {
    const standalone = { [id]: { from, ...props } };
    const operator = { [id]: props };
    const operators = createValidatorFromSchema(effectOperatorSchema);
    const pure = createValidatorFromSchema(expressionSchema);
    expect({
      standalone: accepts(standalone),
      tuple: accepts({ [id]: [from, props] }),
      operator: operators.validate(operator).valid,
      pipeline: accepts({ '@expr/pipeline': [from, operator] }),
      nested: accepts({ '@expr/log': { from: standalone } }),
      missingSource: accepts(operator),
      operatorSource: operators.validate(standalone).valid,
      unknownStandalone: accepts({ [id]: { from, ...props, unexpected: true } }),
      unknownOperator: operators.validate({ [id]: { ...props, unexpected: true } }).valid,
      unknownTuple: accepts({ [id]: [from, { ...props, unexpected: true }] }),
      pure: pure.validate(standalone).valid,
    }).toEqual({
      standalone: true,
      tuple: true,
      operator: true,
      pipeline: true,
      nested: true,
      missingSource: false,
      operatorSource: true,
      unknownStandalone: false,
      unknownOperator: false,
      unknownTuple: false,
      pure: false,
    });
  });

  it('accepts explicit standalone sources and effect pipelines using expression templates', () => {
    expect([
      accepts({ '@expr/http': { from, ...request } }),
      accepts({
        '@expr/use': { ref: './notifications.templates.json#slack', params: { credential } },
      }),
      accepts({
        '@expr/pipeline': [
          from,
          { '@expr/http': request },
          { '@expr/assert': { error: "if(status = 200, NULL, 'Failed')" } },
        ],
      }),
      accepts({ '@expr/assert': { from: 'response', error: 'message' } }),
      accepts({
        '@expr/pipeline': [
          from,
          { '@expr/use': './notifications.templates.json#slack' },
          { '@expr/assert': 'error_message' },
        ],
      }),
    ]).toEqual([true, true, true, true, true]);
  });

  it('composes standalone effects without admitting them to ordinary expressions', () => {
    const expression = {
      '@expr/assert': {
        from: { '@expr/http': { from, ...request } },
        error: "if(status = 200, NULL, 'Failed')",
      },
    };
    expect(accepts(expression)).toBe(true);
    expect(createValidatorFromSchema(expressionSchema).validate(expression).valid).toBe(false);
  });

  it('accepts source overrides without admitting effects to pure expressions', () => {
    const httpOperator = createValidatorFromSchema(exprHTTPOperatorSchema);
    const assertOperator = createValidatorFromSchema(exprAssertOperatorSchema);
    const pure = createValidatorFromSchema(expressionSchema);
    const operator = createValidatorFromSchema(expressionOperatorSchema);
    expect([
      accepts({ '@expr/http': request }),
      accepts({ '@expr/assert': { error: 'message' } }),
      httpOperator.validate({ '@expr/http': request }).valid,
      httpOperator.validate({ '@expr/http': { from, ...request } }).valid,
      assertOperator.validate({ '@expr/assert': { error: 'message' } }).valid,
      assertOperator.validate({ '@expr/assert': 'message' }).valid,
      assertOperator.validate({ '@expr/assert': { from, error: 'message' } }).valid,
      pure.validate({ '@expr/http': { from, ...request } }).valid,
      operator.validate({ '@expr/assert': 'message' }).valid,
      pure.validate({ '@expr/pipeline': [from, { '@expr/http': request }] }).valid,
    ]).toEqual([false, false, true, true, true, true, true, false, false, false]);
  });

  it.each([
    { slack: {} },
    { '@expr/http': { from, url: 'https://example.com', authentication: { bearer: 'plaintext' } } },
    {
      '@expr/http': { from, url: 'https://example.com', headers: { 'X-Token\r\nInjected': 'bad' } },
    },
    { '@expr/http': { from, url: 'https://example.com', response: 'json' } },
    { '@expr/http': { from, url: 'https://example.com', body: { json: {}, text: 'bad' } } },
    { '@expr/http': { from, url: 'https://example.com', timeout_ms: 0 } },
    { '@expr/assert': { from: false, error: 'message' } },
    { '@expr/http': { from: false, ...request } },
    { '@expr/assert': { from, error: false } },
    { '@expr/assert': { from, schema: {} } },
  ])('rejects malformed effect declarations: %j', (value) => {
    expect(accepts(value)).toBe(false);
  });

  it('keeps credential values outside secret declarations', () => {
    expect([
      secrets.validate({}).valid,
      secrets.validate({
        description: 'Notification credential',
        source: { managed: { revision: 'r1' } },
      }).valid,
      secrets.validate({ description: 42 }).valid,
      secrets.validate({ kind: 'slack_bot_token' }).valid,
      secrets.validate({ value: 'plaintext' }).valid,
      secretInput.validate(credential).valid,
      secretInput.validate({ '@expr/secret': { '@expr/get': 'path' } }).valid,
      secretInput.validate({ '@expr/secret': './token.txt' }).valid,
    ]).toEqual([false, true, false, false, false, true, false, false]);
  });

  it('normalizes credential parameters relative to their authoring template', () => {
    const doc = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({
        templates: {
          expressions: {
            forwarded: {
              reference: {
                '@expr/use': { ref: '../shared.templates.json#slack', params: { credential } },
              },
            },
          },
        },
      }),
      { path: '@frames/team/notifications.templates.json', cached: testInterning.cached },
    );
    expect(doc.definition.templates.expressions).toEqual({
      forwarded: {
        reference: {
          '@expr/use': {
            ref: '@frames/shared.templates.json#slack',
            params: { credential: { '@expr/secret': '@frames/team/token.secret.json' } },
          },
        },
      },
    });
  });

  it('lowers connection shorthand and disambiguates single connections from named maps', () => {
    expect(lowerThen({ ref: './team.templates.json#ops', params: { channel: 'ops' } })).toEqual({
      '@expr/use': { ref: './team.templates.json#ops', params: { channel: 'ops' } },
    });
    const valid = (then: unknown) =>
      workflows.validate({
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: false,
            execute: { steps: [from] },
            then,
          },
        },
      }).valid;
    expect([
      valid('./team.templates.json#ops'),
      valid({ ref: './team.templates.json#ops' }),
      valid({ '@expr/log': { message: 'done' } }),
      valid({ '@expr/literal': 1 }),
      valid({ ops: './team.templates.json#ops' }),
      valid({ ops: { ref: './team.templates.json#ops' } }),
      valid({ ops: { '@expr/pipeline': { steps: [{ '@expr/log': {} }] } } }),
      valid({}),
      valid({ ref: { '@expr/log': {} } }),
      valid({ '@expr/log': './team.templates.json#ops' }),
      valid({ ops: { steps: [] } }),
      valid({ ref: 'ops', other: { '@expr/log': {} } }),
    ]).toEqual([true, true, true, true, true, true, true, true, false, false, false, false]);
  });

  it('accepts detector attachments and use in workflow pipeline steps', () => {
    expect(
      workflows.validate({
        workflows: {
          detector: {
            title: 'Detector',
            enabled: true,
            schedule: false,
            execute: {
              threshold: {
                from: 'logs',
                value: 'count()',
                alert: { levels: { warning: { above: 10 } } },
                then: {
                  ops: {
                    '@expr/pipeline': { steps: [{ '@expr/use': './team.templates.json#ops' }] },
                  },
                },
              },
            },
          },
          steps: {
            title: 'Steps',
            enabled: true,
            schedule: false,
            execute: { steps: [from, { '@expr/use': './team.templates.json#ops' }] },
          },
        },
      }).valid,
    ).toBe(true);
  });
});

describe('connector template examples', () => {
  it('validates the shipped Slack and GitHub connector templates', async () => {
    const document = MergedDocument.fromText(
      templatesDocumentKind,
      await readFile(
        new URL(
          '../../../../integrations/noemata/frames/providers.templates.json',
          import.meta.url,
        ),
        'utf8',
      ),
      { path: '@frames/@noemata/providers.templates.json', cached: testInterning.cached },
    );
    expect(
      createValidatorFromSchema(templatesFileDefinitionSchema).validate(document.definition).errors,
    ).toEqual([]);
    expect(Object.keys(document.definition.templates?.connectors ?? {})).toEqual([
      'slack_post_message',
      'github_create_issue',
    ]);
  });

  it('does not register HTTP, secret, or assertion execution in the reactive runtime', () => {
    const registry = createExpressionRegistry();
    expect(
      ['@expr/http', '@expr/secret', '@expr/assert'].map((type) => registry.has(type)),
    ).toEqual([false, false, false]);
  });
});
