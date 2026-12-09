import { expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  exprMapOperatorSchema,
  exprMapSchema,
} from '@noemata/frames-schema/blocks/nodes/expressions/map/map_schema.ts';

const from = { '@expr/literal': [] };
const as = { payload: { '@expr/json_parse': {} } };

test.each([
  { input: { from, as }, standalone: true, operator: true },
  { input: [from, { as }], standalone: true, operator: true },
  { input: { as }, standalone: false, operator: true },
  { input: { from, columns: as }, standalone: false, operator: false },
  { input: as, standalone: false, operator: false },
  { input: [from, as], standalone: false, operator: false },
])('validates map forms: $input', ({ input, standalone, operator }) => {
  const expression = { '@expr/map': input };
  expect({
    standalone: createValidatorFromSchema(exprMapSchema).validate(expression).valid,
    operator: createValidatorFromSchema(exprMapOperatorSchema).validate(expression).valid,
  }).toEqual({ standalone, operator });
});
