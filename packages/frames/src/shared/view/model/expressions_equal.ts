import isEqual from 'lodash-es/isEqual.js';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import { viewMeasureOf } from '@noemata/frames-schema/view/measure/measure_node.ts';
import { ViewMeasureScalarNode, type ViewScalarNode } from './view_scalar_node.ts';

/**
 * Whether two expressions are the same node or have the same structure. Tables
 * built from one base share its nodes, so the identity check answers for them
 * without computing a key.
 */
export function expressionsEqual(a: QueryExpressionNode, b: QueryExpressionNode): boolean {
  return a === b || structuralKey(a) === structuralKey(b);
}

/** {@link expressionsEqual} over optional expressions; two absent expressions are equal. */
export function optionalExpressionsEqual(
  a: QueryExpressionNode | undefined,
  b: QueryExpressionNode | undefined,
): boolean {
  return a === undefined || b === undefined ? a === b : expressionsEqual(a, b);
}

/**
 * Whether two scalars of one name denote the same scalar: the same
 * expression node or structure, or the same authored measure. Different kinds
 * never agree.
 */
export function scalarDefinitionsEqual(a: ViewScalarNode, b: ViewScalarNode): boolean {
  if (a instanceof ViewMeasureScalarNode || b instanceof ViewMeasureScalarNode) {
    return (
      a instanceof ViewMeasureScalarNode &&
      b instanceof ViewMeasureScalarNode &&
      isEqual(viewMeasureOf(a.measure), viewMeasureOf(b.measure))
    );
  }
  return expressionsEqual(a.expression, b.expression);
}
