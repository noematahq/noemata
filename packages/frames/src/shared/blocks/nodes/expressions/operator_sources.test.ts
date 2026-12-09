import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { Table } from '@noemata/table/table.ts';
import {
  expressionOperatorSchema,
  expressionSchema,
  type Expression,
} from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { exprSetContextOperatorSchema } from '@noemata/frames-schema/blocks/nodes/expressions/set_context/set_context_schema.ts';
import { useCompiler } from '../../runtime/hooks/use_compiler.ts';
import { createCompilerEnv } from '../testing/create_compiler_env.ts';

const from = { '@expr/literal': [] };
const cases: Record<string, Record<string, unknown>> = {
  '@expr/filter': { where: 'true' },
  '@expr/cel': { expression: 'value' },
  '@expr/handlebars': { template: '{{value}}' },
  '@expr/json_parse': {},
  '@expr/map': { as: {} },
  '@expr/derive': { as: {} },
  '@expr/merge_map': { into: 'attributes', entries: {} },
  '@expr/nest': { into: 'nested', by: ['id'] },
  '@expr/unnest': { column: 'nested' },
  '@expr/pipeline': { steps: [] },
  '@expr/use': { ref: '#parse' },
};

test.each(Object.entries(cases))(
  '%s accepts explicit source forms in operator position',
  (id, props) => {
    const operator = createValidatorFromSchema(expressionOperatorSchema);
    const expression = createValidatorFromSchema(expressionSchema);
    const object = { [id]: { from, ...props } };
    const tuple = { [id]: [from, props] };
    expect({
      inherited: operator.validate({ [id]: props }).valid,
      objectExpression: expression.validate(object).valid,
      objectOperator: operator.validate(object).valid,
      tupleExpression: expression.validate(tuple).valid,
      tupleOperator: operator.validate(tuple).valid,
    }).toEqual({
      inherited: true,
      objectExpression: true,
      objectOperator: true,
      tupleExpression: true,
      tupleOperator: true,
    });
  },
);

test('context entries accept operators and require expressions to select an identity source', () => {
  const validate = createValidatorFromSchema(exprSetContextOperatorSchema);
  const entries = {
    inherited: { '@expr/use': '#parse' },
    explicit: { '@expr/use': { from, ref: '#parse' } },
    identity: { '@expr/pipeline': { from: { '@expr/get': 'config' }, steps: [] } },
    literal: { '@expr/literal': 1 },
    nestedScope: { '@expr/set_context': { entries: {} } },
    stateWrite: { '@expr/set_workflow_state': 'key' },
  };
  expect(
    Object.fromEntries(
      Object.entries(entries).map(([name, value]) => [
        name,
        validate.validate({ '@expr/set_context': { entries: { value } } }).valid,
      ]),
    ),
  ).toEqual({
    inherited: true,
    explicit: true,
    identity: true,
    literal: false,
    nestedScope: false,
    stateWrite: false,
  });
});

test('explicit pipeline sources preserve preceding execution and reactive updates', async () => {
  const { hooks, context } = await createCompilerEnv([
    '@expr/pipeline',
    '@expr/literal',
    '@expr/raw',
    '@expr/_fn',
  ]);
  const input = new BehaviorSubject('first');
  const seen: unknown[] = [];
  const values: unknown[] = [];
  const expression: Expression = {
    '@expr/pipeline': [
      { '@expr/raw': input },
      {
        '@expr/_fn': {
          callback: (value) => {
            seen.push(value);
            return value;
          },
        },
      },
      { '@expr/pipeline': { from: { '@expr/literal': 'override' }, steps: [] } },
    ],
  };
  const result = hooks.cycle(() => useCompiler()(expression, context));
  const sub = result.subscribe((value) => values.push(value));
  try {
    input.next('second');
    expect({ seen, values }).toEqual({
      seen: ['first', 'second'],
      values: ['override', 'override'],
    });
  } finally {
    sub.unsubscribe();
    hooks.dispose();
    context.dispose();
  }
});

test('map entries can explicitly select another column', async () => {
  const { hooks, context } = await createCompilerEnv([
    '@expr/map',
    '@expr/literal',
    '@expr/json_parse',
    '@expr/_fn',
  ]);
  try {
    const table = Table.fromDocuments([{ left: '1', right: '2' }]);
    const result = hooks.cycle(() =>
      useCompiler()<Table>(
        {
          '@expr/map': {
            from: { '@expr/literal': table },
            as: {
              left: { '@expr/json_parse': { from: { '@expr/literal': table.getChild('right') } } },
            },
          },
        },
        context,
      ),
    );
    expect((await firstValueFrom(result)).toRecords()).toEqual([{ left: 2, right: '2' }]);
  } finally {
    hooks.dispose();
    context.dispose();
  }
});
