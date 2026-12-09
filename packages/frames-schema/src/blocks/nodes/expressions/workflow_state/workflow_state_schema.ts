import { ts, type Definition, type Schema } from '@noemata/tinyschema';
import type { ExpressibleValue } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleValueSchema } from '../../expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/** Reads the run-start workflow state by key. */
export type ExprWorkflowStateInput<T = unknown> =
  | string
  | {
      /** Key in the workflow's stored state map. */
      key: string;
      /** Fallback value (may itself be an expression), used when the key is absent. */
      defaults?: ExpressibleValue<T>;
    };

/**
 * Keys an authored state read/write may not use: the `noemata.*` namespace
 * is runtime-reserved — the detection machinery stores its own carried state
 * there (`noemata.alert`), and an authored write under it would corrupt what
 * the runtime reads back.
 */
const WORKFLOW_STATE_KEY_PATTERN = /^(?!noemata\.).+$/;

export const workflowStateKeySchema: Schema<string> = ts.string({
  pattern: WORKFLOW_STATE_KEY_PATTERN.source,
});

/** The `defaults` slot is what a stored value decodes into, so it is the slot type. */
export function exprWorkflowStateInputSchema(defaults: Schema): Schema<ExprWorkflowStateInput> {
  return ts.oneOf([
    workflowStateKeySchema,
    ts.object(
      {
        key: workflowStateKeySchema,
        defaults,
      },
      { required: ['key'], additionalProperties: false },
    ),
  ]);
}

export type ExprWorkflowState<T = unknown> = {
  '@expr/workflow_state': ExprWorkflowStateInput<T>;
};

export const exprWorkflowStateSchema: Definition<ExprWorkflowState> = blocksDocument.def(
  'ExprWorkflowState',
  ts.robject({
    '@expr/workflow_state': blocksDocument.def(
      'ExprWorkflowStateInput',
      ts.lazy(() => exprWorkflowStateInputSchema(expressibleValueSchema)),
    ),
  }),
);

export const WORKFLOW_STATE_TYPE = '@expr/workflow_state';

/** Resolve the state key from either the shorthand or the object form. */
export function workflowStateKey(input: ExprWorkflowStateInput): string {
  return typeof input === 'string' ? input : input.key;
}
