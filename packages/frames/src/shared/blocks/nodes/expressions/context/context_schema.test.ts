import { expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  expressionOperatorSchema,
  expressionSchema,
} from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';

const operator = { extend: {}, expression: { '@expr/pipeline': { steps: [] } } };

test('context operators accept inherited and explicit sources', () => {
  for (const input of [
    operator,
    { ...operator, from: { '@expr/literal': 1 } },
    [{ '@expr/literal': 1 }, operator],
  ]) {
    expect(
      createValidatorFromSchema(expressionOperatorSchema).validate({ '@expr/context': input })
        .valid,
    ).toBe(true);
  }
});

test('standalone context operators require a source', () => {
  expect(
    createValidatorFromSchema(expressionSchema).validate({ '@expr/context': operator }).valid,
  ).toBe(false);
  expect(
    createValidatorFromSchema(expressionSchema).validate({
      '@expr/context': { ...operator, from: { '@expr/literal': 1 } },
    }).valid,
  ).toBe(true);
});

test('context schemas reject unknown properties', () => {
  expect(
    createValidatorFromSchema(expressionOperatorSchema).validate({
      '@expr/context': { ...operator, typo: true },
    }).valid,
  ).toBe(false);
});
