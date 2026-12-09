import type {
  ExprPairedQueryInput,
  PairedQueryBackground,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/paired_query_schema.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import {
  structuredQueryNode,
  type AuthoredStructuredQueryNode,
} from './authored_structured_query_node.ts';
import { planPairedQuery, type PairedQueryStep } from './paired_query_plan.ts';

/** A planned sub-query and the query node it runs. */
export interface PairedQueryRun {
  step: PairedQueryStep;
  query: AuthoredStructuredQueryNode;
}

/**
 * Coerce a resolved `background` slot to a declared background, or
 * `undefined` for "no background". Anything unrecognised — `false`, `null`,
 * a stray string from a URL toggle, or a value still pending — reads as
 * absent, which is what lets a page-level comparison switch degrade to the
 * foreground alone instead of erroring.
 */
export function resolveBackground(value: unknown): PairedQueryBackground | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  return 'select' in value || 'timerange' in value ? (value as PairedQueryBackground) : undefined;
}

/**
 * Plans the sub-queries and creates a query node for each step. A
 * `PairedQueryDefinitionNode` keeps the runs, and each step's node keeps the
 * walk and lowerings of its query.
 */
export function planPairedQueryRuns(
  input: ExprPairedQueryInput,
  background: PairedQueryBackground | undefined,
  hasComparison: boolean,
): PairedQueryRun[] {
  return planPairedQuery(input, background, hasComparison).map((step) => {
    const { type, value } = fromExternalVariant(step.query);
    return { step, query: structuredQueryNode(type, value, null) };
  });
}
