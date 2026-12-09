import { expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import {
  exprGroupingSetOperatorSchema,
  exprGroupingSetSchema,
} from '@noemata/frames-schema/blocks/nodes/expressions/grouping_set/grouping_set_schema.ts';

const validate = blocksDocument.toValidator({ root: exprGroupingSetSchema });
const validateOperator = blocksDocument.toValidator({ root: exprGroupingSetOperatorSchema });

const SOURCE = { '@expr/get': 'runs' };

/**
 * Both surface forms take `set`, an optional `grouping`, and a query body. The
 * schema is closed, so it rejects a mistyped clause.
 */
const INPUTS: Record<string, unknown> = {
  'object form': { from: SOURCE, set: 'by_workflow' },
  'tuple form': [SOURCE, { set: 'by_workflow' }],
  'positional set': { from: SOURCE, set: 1 },
  'named label column': { from: SOURCE, set: 'by_workflow', grouping: 'set' },
  'select body': { from: SOURCE, set: 'by_workflow', select: ['WorkflowRef', 'runs'] },
  'ranking body': {
    from: SOURCE,
    set: 'by_workflow',
    select: [{ as: { workflow: 'WorkflowRef', runs: 'runs' } }],
    where: 'runs > 0',
    order_by: { by: { runs: 'DESC' } },
    limit: 5,
  },
  'expressible select': {
    from: SOURCE,
    set: 'by_workflow',
    select: { '@expr/get_context': 'cols' },
  },
  'no set': { from: SOURCE, select: 'runs' },
  'no from': { set: 'by_workflow' },
  'mistyped clause': { from: SOURCE, set: 'by_workflow', selct: 'runs' },
  'boolean set': { from: SOURCE, set: true },
};

test('accepts the reader forms and rejects an incomplete or mistyped one', () => {
  const accepted = Object.entries(INPUTS)
    .filter(([, input]) => validate.validate({ '@expr/grouping_set': input }).valid)
    .map(([name]) => name);
  expect(accepted.sort()).toEqual(
    [
      'object form',
      'tuple form',
      'positional set',
      'named label column',
      'select body',
      'ranking body',
      'expressible select',
    ].sort(),
  );
});

test('the operator form accepts inherited and explicit sources', () => {
  const accepts = (input: unknown) =>
    validateOperator.validate({ '@expr/grouping_set': input }).valid;
  expect([
    accepts({ set: 'totals' }),
    accepts({ set: 'by_workflow', select: ['WorkflowRef', 'runs'] }),
    accepts({ from: SOURCE, set: 'totals' }),
    accepts({ select: 'runs' }),
  ]).toEqual([true, true, true, false]);
});
