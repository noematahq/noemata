import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { Expression, ExpressionOperator } from '../index.ts';
import { expressionOperatorSchema, expressionSchema } from '../index.ts';

/** An operator evaluated over the selected source and bound in the downstream context. */
export type SetContextEntry = Exclude<
  ExpressionOperator,
  { '@expr/set_context': unknown } | { '@expr/set_workflow_state': unknown }
>;

/**
 * Props for `@expr/set_context` — an operator-only expression, meaningful in
 * pipeline and workflow-step position, where the fold rewrites it into a
 * scope extension over the *rest* of the pipeline. Its data-flow output is
 * its selected source (a tap). Pure scoping in every host — frames pipelines and
 * workflow steps alike: nothing is journaled, and reads use
 * `@expr/get_context` like any other named entry. Durable cross-run state is
 * `@expr/set_workflow_state`.
 *
 * Outside a fold (a generic operator slot that invokes `[from, props]`
 * directly) there is no "rest of the pipeline" to scope, so the compiler
 * rejects it with a pointed error.
 */
interface ExprSetContextInputProps {
  from?: Expression;
  entries: Record<string, SetContextEntry>;
}

/**
 * Published names: identifier-shaped and never starting with `_`. Entries
 * land in the same string-keyed scope the runtime publishes its own values
 * under that prefix (`_timerange`, `_timerange_evaluation`, `_filter`), and
 * an authored entry of the same name would shadow them for the rest of the
 * pipeline.
 */
const CONTEXT_ENTRY_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

const exprSetContextInputPropsSchema = ts.exact<ExprSetContextInputProps>()(
  blocksDocument.def(
    'ExprSetContextInputProps',
    ts.object(
      {
        from: ts.lazy(() => expressionSchema),
        entries: ts.object(
          {},
          {
            additionalProperties: ts.lazy(() =>
              ts.defaults(
                {
                  allOf: [
                    expressionOperatorSchema,
                    {
                      not: {
                        anyOf: [
                          { type: 'object', properties: {}, required: ['@expr/set_context'] },
                          {
                            type: 'object',
                            properties: {},
                            required: ['@expr/set_workflow_state'],
                          },
                        ],
                      },
                    },
                  ],
                },
                ts.any<SetContextEntry>(),
              ),
            ),
            propertyNames: ts.string({ pattern: CONTEXT_ENTRY_NAME_PATTERN.source }),
          },
        ),
      },
      { required: ['entries'], additionalProperties: false },
    ),
  ),
);

export type ExprSetContextOperator = {
  '@expr/set_context': ExprSetContextInputProps;
};

export const exprSetContextOperatorSchema = ts.exact<ExprSetContextOperator>()(
  blocksDocument.def(
    'ExprSetContextOperator',
    ts.robject({
      '@expr/set_context': exprSetContextInputPropsSchema,
    }),
  ),
);

export const SET_CONTEXT_TYPE = '@expr/set_context';

/** The operator entries an enclosing fold must rewrite — see the fold sites. */
export function isSetContextOperator(step: unknown): step is ExprSetContextOperator {
  return (
    typeof step === 'object' &&
    step !== null &&
    SET_CONTEXT_TYPE in step &&
    Object.keys(step).length === 1
  );
}
