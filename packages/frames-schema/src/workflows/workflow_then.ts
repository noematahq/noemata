import { ts, type Definition } from '@noemata/tinyschema';
import { NODE_ID_PATTERN, workflowsDocument } from '../schema_documents.ts';
import {
  invocationStepSchema,
  templateExpressionSchema,
  type InvocationStep,
  type TemplateExpression,
} from '../effects/template_expression.ts';
import {
  templateUseInputSchema,
  type TemplateUseInput,
} from '../templates/use_template_input_schema.ts';
import { isConnectorRef } from '../connectors/connector_ref.ts';
import type { ExprConnect } from '../effects/connect_schema.ts';

/**
 * A connector or expression-template reference, or an expression evaluated
 * with the workflow output available as input. A reference whose file is a
 * connectors file names a connector entry; any other reference names an
 * expression template.
 */
export type WorkflowConnection = TemplateUseInput | TemplateExpression | InvocationStep;
export type WorkflowBranches = Record<string, WorkflowConnection>;
export type WorkflowThen = WorkflowConnection | WorkflowBranches;

const workflowConnectionSchema: Definition<WorkflowConnection> = workflowsDocument.def(
  'WorkflowConnection',
  ts.lazy(() => ts.anyOf([templateUseInputSchema, templateExpressionSchema, invocationStepSchema])),
);
export const workflowThenSchema: Definition<WorkflowThen> = workflowsDocument.def(
  'WorkflowThen',
  ts.lazy(() =>
    ts.oneOf([
      workflowConnectionSchema,
      ts.object(
        {},
        {
          propertyNames: ts.string({ pattern: `^(?!ref$)${NODE_ID_PATTERN.source.slice(1)}` }),
          additionalProperties: workflowConnectionSchema,
        },
      ),
    ]),
  ),
);

/** Distinguish a single connection from a map without interpreting its parameters. */
function isWorkflowConnection(input: WorkflowThen): input is WorkflowConnection {
  return (
    typeof input === 'string' ||
    'ref' in input ||
    Object.keys(input).some((key) => key.startsWith('@expr/'))
  );
}

/** Give a single connection a stable name for execution reports. */
export function normalizeThen(input: WorkflowThen | undefined): WorkflowBranches {
  return input === undefined ? {} : isWorkflowConnection(input) ? { default: input } : input;
}

/** Maps merge by name; a single connection replaces the previous attachment. */
export function mergeThen(
  base: WorkflowThen | undefined,
  override: WorkflowThen | undefined,
): WorkflowThen | undefined {
  if (override === undefined) {
    return base;
  }
  if (base === undefined || isWorkflowConnection(base) || isWorkflowConnection(override)) {
    return override;
  }
  return { ...base, ...override };
}

/** Lower reference shorthand to a connector call or a template expression. */
export function lowerThen(input: WorkflowConnection): TemplateExpression | InvocationStep {
  if (typeof input !== 'string' && !('ref' in input)) {
    return input;
  }
  return lowerConnection(input);
}

/** The expression a reference shorthand lowers to, by the kind of file it names. */
export function lowerConnection(
  input: TemplateUseInput,
): ExprConnect | { '@expr/use': TemplateUseInput } {
  const ref = typeof input === 'string' ? input : input.ref;
  return isConnectorRef(ref) ? { '@expr/connect': input } : { '@expr/use': input };
}
