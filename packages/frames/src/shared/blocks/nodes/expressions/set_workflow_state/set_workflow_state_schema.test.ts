import { expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  expressionSchema,
  expressionOperatorSchema,
} from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';

const expression = createValidatorFromSchema(expressionSchema);
const operator = createValidatorFromSchema(expressionOperatorSchema);

test.each([
  { value: { '@expr/workflow_state': 'count' }, read: true, write: false },
  { value: { '@expr/workflow_state': { key: 'count', defaults: 0 } }, read: true, write: false },
  { value: { '@expr/set_workflow_state': 'count' }, read: false, write: true },
  {
    value: { '@expr/set_workflow_state': { key: 'count', from: { '@expr/literal': 1 } } },
    read: false,
    write: true,
  },
  {
    value: { '@expr/set_workflow_state': { key: 'count', defaults: 0 } },
    read: false,
    write: false,
  },
  { value: { '@expr/set_workflow_state': 'noemata.alert' }, read: false, write: false },
])('separates state reads and writes: $value', ({ value, read, write }) => {
  expect({ read: expression.validate(value).valid, write: operator.validate(value).valid }).toEqual(
    { read, write },
  );
});
