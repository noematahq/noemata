import { Ajv2019 } from 'ajv/dist/2019.js';
import { expect, test } from 'vitest';
import { ts, createValidatorFromSchema, coalesceSchemaErrors } from '@noemata/tinyschema';
import { authoredWorkflowDefinitionSchema } from './workflows/workflow_definition.ts';
import { serializeSchemaDocuments } from './schema_document_set.ts';
import {
  contextQueryInputSchema,
  contextQueryOperatorInputSchema,
} from './blocks/nodes/expressions/query/query_schema.ts';
import { blockSchema } from './blocks/nodes/blocks/index.ts';
import { secretDefinitionSchema } from './secrets/secret_definition.ts';
import { tableOverflowSchema } from './blocks/nodes/blocks/table/table_schema.ts';

function createAjv() {
  const ajv = new Ajv2019({
    strict: false,
    strictSchema: true,
    validateFormats: false,
    inlineRefs: false,
  });
  ajv.addKeyword('suggestSortText');
  return ajv;
}

test('every emitted document compiles as draft 2019-09 with strict keyword checking', () => {
  const ajv = createAjv();
  const documents = serializeSchemaDocuments();
  for (const { schema } of documents) {
    ajv.addSchema(schema);
  }
  expect(
    documents.map(({ fileName }) => ({ fileName, compiled: !!ajv.getSchema(fileName) })),
  ).toEqual(documents.map(({ fileName }) => ({ fileName, compiled: true })));
});

test('AJV and cfworker agree on authored workflow expression and tuple boundaries', () => {
  const schema = ts.standalone(authoredWorkflowDefinitionSchema, { draft: 'draft/2019-09' });
  const ajv = createAjv().compile(schema);
  const cfworker = createValidatorFromSchema(authoredWorkflowDefinitionSchema);
  const cases = [
    { step: { '@expr/literal': 1 }, valid: true },
    { step: { '@expr/from_templates': {} }, valid: true },
    {
      step: {
        '@expr/from_templates': {
          filter: { paths: ['@frames/**/*.templates.json'], owner: 'subtree' },
          where: "Kind = 'block'",
          order_by: { by: { Name: 'asc' } },
          limit: 10,
        },
      },
      valid: true,
    },
    { step: { '@expr/from_templates': { where: { '@expr/literal': 'Kind = 1' } } }, valid: true },
    { step: { '@expr/from_templates': { plan: true } }, valid: false },
    { step: { '@expr/from_templates': { filter: { paths: [] } } }, valid: false },
    { step: { '@expr/from_templates': { filter: { owner: 'anywhere' } } }, valid: false },
    { step: { '@expr/from_templates': { unknown: true } }, valid: false },
    { step: { '@expr/does_not_exist': 1 }, valid: false },
    { step: { '@expr/pipeline': [{ '@expr/literal': 1 }] }, valid: true },
    {
      step: { '@expr/pipeline': [{ '@expr/literal': 1 }, { steps: [] }] },
      valid: true,
    },
    { step: { '@expr/pipeline': [] }, valid: false },
    { step: { '@expr/pipeline': [{ '@expr/literal': 1 }, { steps: 'invalid' }] }, valid: false },
  ];
  expect(
    cases.map(({ step }) => {
      const workflow = {
        title: 'Example',
        enabled: true,
        schedule: { every: '1m' },
        execute: { steps: [step] },
      };
      return { step, ajv: ajv(workflow), cfworker: cfworker.validate(workflow).valid };
    }),
  ).toEqual(cases.map(({ step, valid }) => ({ step, ajv: valid, cfworker: valid })));
});

test('query operators preserve evaluated properties with an inactive exclusion', () => {
  const schema = ts.standalone(contextQueryOperatorInputSchema, { draft: 'draft/2019-09' });
  const ajv = createAjv().compile(schema);
  const cfworker = createValidatorFromSchema(contextQueryOperatorInputSchema);
  const cases = [
    { value: { select: ['foo'] }, valid: true },
    { value: { from: 'events', select: ['foo'] }, valid: true },
    { value: { select: ['foo'], extra: true }, valid: false },
    { value: { from: 'events', union_all: ['a', 'b'] }, valid: false },
    { value: { from: 'events', select: ['foo'], extra: true }, valid: false },
    { value: { select: 42 }, valid: false },
    { value: { union_all: ['a', 'b'] }, valid: true },
  ];
  expect(
    cases.map(({ value }) => ({
      value,
      ajv: ajv(value),
      cfworker: cfworker.validate(value).valid,
    })),
  ).toEqual(cases.map(({ value, valid }) => ({ value, ajv: valid, cfworker: valid })));
});

test.each([
  ['query', contextQueryInputSchema, { from: 'events' }],
  ['operator', contextQueryOperatorInputSchema, {}],
] as const)('shared %s clauses preserve nested expression validation', (_name, schema, source) => {
  const ajv = createAjv().compile(ts.standalone(schema, { draft: 'draft/2019-09' }));
  const cfworker = createValidatorFromSchema(schema);
  const cases = [
    { clause: { select: { '@expr/literal': [{ as: { total: 'count()' } }] } }, valid: true },
    { clause: { select: { '@expr/literal': [42] } }, valid: false },
    {
      clause: {
        select: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'mode' },
              default: [{ as: { total: { '@expr/get': 'metric' } } }],
            },
          },
        },
      },
      valid: true,
    },
    {
      clause: {
        select: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'mode' },
              default: [{ as: { total: false } }],
            },
          },
        },
      },
      valid: false,
    },
    { clause: { group_by: { '@expr/literal': { grouping_sets: [['Host'], []] } } }, valid: true },
    { clause: { group_by: { '@expr/literal': { grouping_sets: [[false]] } } }, valid: false },
    { clause: { where: { '@expr/state': { defaults: 'Value > 0' } } }, valid: true },
    { clause: { where: { '@expr/state': { defaults: 42 } } }, valid: false },
    { clause: { left_join: { from: { query: { from: 'other' } }, using: 'Id' } }, valid: true },
    { clause: { left_join: { from: { query: { from: 'other' } }, typo: 'Id' } }, valid: false },
    { clause: { with: { recent: { cte: { query: { from: 'other' } } } } }, valid: true },
    {
      clause: { with: { recent: { cte: { query: { from: 'other' } }, typo: true } } },
      valid: false,
    },
  ];
  expect(
    cases.map(({ clause }) => {
      const query = { ...source, ...clause };
      return { clause, ajv: ajv(query), cfworker: cfworker.validate(query).valid };
    }),
  ).toEqual(cases.map(({ clause, valid }) => ({ clause, ajv: valid, cfworker: valid })));
});

test('shared block fragments preserve required fields, dependencies, and closed boundaries', () => {
  const ajv = createAjv().compile(ts.standalone(blockSchema, { draft: 'draft/2019-09' }));
  const cfworker = createValidatorFromSchema(blockSchema);
  const cases = [
    { value: { '@block/column': { items: [], gap: 'md', padding: 'md' } }, valid: true },
    { value: { '@block/column': { gap: 'md' } }, valid: false },
    { value: { '@block/column': { items: [], typo: true } }, valid: false },
    { value: { '@block/frame': { route: 'services', '@block/text': 'Hello' } }, valid: true },
    {
      value: {
        '@block/frame': { frame_id: 'services/checkout', block: { '@block/text': 'Hello' } },
      },
      valid: true,
    },
    { value: { '@block/frame': { '@block/text': 'Hello' } }, valid: false },
    {
      value: { '@block/frame': { route: 'services', '@block/text': 'Hello', typo: true } },
      valid: false,
    },
    {
      value: {
        '@block/frame': {
          route: 'services',
          frame_id: 'services/checkout',
          '@block/text': 'Hello',
        },
      },
      valid: false,
    },
    { value: { '@block/panel': { title: 'Overview', '@block/text': 'Hello' } }, valid: true },
    { value: { '@block/panel': { title: true, '@block/text': 'Hello' } }, valid: false },
    { value: { '@block/stat': { title: 'Count', value: 1 } }, valid: true },
    { value: { '@block/stat': { value: 1 } }, valid: false },
    {
      value: {
        '@block/waterfall': {
          from: 'data',
          x1: 'Start',
          x2: 'End',
          y: 'Id',
          label: 'Name',
          description: 'Details',
        },
      },
      valid: true,
    },
    { value: { '@block/box': { padding: 'md', '@block/text': 'Hello' } }, valid: true },
    {
      value: { '@block/box': { padding: 'md', '@block/text': 'Hello', typo: true } },
      valid: false,
    },
    {
      value: {
        '@block/arc': { pie: { from: 'data', group: 'Kind', value: 'Count', title: 'Pie' } },
      },
      valid: true,
    },
    { value: { '@block/arc': { pie: { from: 'data', value: 'Count' } } }, valid: false },
    {
      value: {
        '@block/arc': { pie: { from: 'data', group: 'Kind', value: 'Count', inner_radius: 0.5 } },
      },
      valid: false,
    },
    {
      value: {
        '@block/arc': { sunburst: { from: 'data', group: ['Kind', 'Name'], value: 'Count' } },
      },
      valid: true,
    },
    { value: { '@block/kv': { from: 'data', columns: [], title: 'Record' } }, valid: true },
    { value: { '@block/kv': { columns: [] } }, valid: false },
    { value: { '@block/kv': { from: 'data', columns: [], sections: [] } }, valid: false },
    {
      value: {
        '@block/timeline': {
          rail: { from: 'data', x1: 'Timestamp', label: 'Name', title: 'Events' },
        },
      },
      valid: true,
    },
    {
      value: {
        '@block/timeline': { rail: { from: 'data', x1: 'Timestamp', label: 'Name', x2: 'End' } },
      },
      valid: false,
    },
    {
      value: {
        '@block/timeline': { rail: { from: 'data', x1: 'Timestamp', label: 'Name', scales: {} } },
      },
      valid: false,
    },
    {
      value: {
        '@block/timeline': {
          tall: { from: 'data', x1: 'Timestamp', label: 'Name', x2: 'End', window: 'IsWindow' },
        },
      },
      valid: true,
    },
  ];
  expect(
    cases.map(({ value }) => ({
      value,
      ajv: ajv(value),
      cfworker: cfworker.validate(value).valid,
    })),
  ).toEqual(cases.map(({ value, valid }) => ({ value, ajv: valid, cfworker: valid })));
});

test('tagged-union diagnostics identify the selected body without unrelated alternatives', () => {
  const secret = createValidatorFromSchema(secretDefinitionSchema).validate({
    source: { env: { name: 42 } },
  });
  const overflow = createValidatorFromSchema(tableOverflowSchema).validate({
    scroll: { extra: true },
  });
  expect(
    [secret, overflow].map((result) => ({
      valid: result.valid,
      leaves: result.errors
        .filter((error) => error.keyword === 'type' || error.keyword === 'false')
        .map((error) => ({ keyword: error.keyword, path: error.instanceLocation })),
      unrelated: result.errors.filter(
        (error) => error.keyword === 'oneOf' || /managed|pagination/.test(error.error),
      ),
    })),
  ).toEqual([
    { valid: false, leaves: [{ keyword: 'type', path: '#/source/env/name' }], unrelated: [] },
    { valid: false, leaves: [{ keyword: 'false', path: '#/scroll/extra' }], unrelated: [] },
  ]);
});

test('missing block fields do not label declared properties as unexpected', () => {
  const validator = createValidatorFromSchema(blockSchema);
  const cases = [
    {
      value: { '@block/graph': { from: 'data', source: 'src' } },
      pointer: '/@block~1graph',
      message: 'Instance does not have required property "target".',
    },
    {
      value: { '@block/table': { columns: [] } },
      pointer: '/@block~1table',
      message: 'Instance does not have required property "from".',
    },
    {
      value: { '@block/stack': { items: [] } },
      pointer: '/@block~1stack',
      message: 'Instance does not have required property "direction".',
    },
    {
      value: { '@block/waffle': { from: 'data', label: 'Name' } },
      pointer: '/@block~1waffle',
      message: 'Instance does not have required property "entity".',
    },
    {
      value: {
        '@block/timeline': { rail: { from: 'data', x1: 'Timestamp', label: 'Name', x2: 'End' } },
      },
      pointer: '/@block~1timeline/rail',
      message: 'Instance has "x2" but does not have "window".',
    },
  ];
  expect(cases.map(({ value }) => coalesceSchemaErrors(validator.validate(value).errors))).toEqual(
    cases.map(({ pointer, message }) => [{ pointer, message }]),
  );
});
