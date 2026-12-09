import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { TemplateQueryFactories } from '@noemata/sql/query_template.ts';
import type { TemplateInput } from '@noemata/sql/query_template_slot.ts';
import type { MacroShape } from './engine/clickhouse_macro_shapes.ts';

/**
 * The body of a template that expands to `shape`: each call and each
 * literal built with `tq`, and each operand as the slot or the input that
 * `operands` holds under the operand's name.
 */
export function macroShapeExpansion(
  shape: MacroShape,
  operands: Readonly<Record<string, TemplateInput<QueryExpressionNode>>>,
  tq: TemplateQueryFactories,
): TemplateInput<QueryExpressionNode> {
  if ('operand' in shape) {
    const operand = operands[shape.operand];
    if (operand === undefined) {
      throw new TypeError(`A macro expansion has no operand named ${shape.operand}.`);
    }
    return operand;
  }
  if ('string' in shape) {
    return tq.string(shape.string);
  }
  if ('number' in shape) {
    return tq.number(shape.number);
  }
  const { name, arguments: parts } = shape.call;
  const args: TemplateInput<QueryExpressionNode>[] = [];
  for (const part of parts) {
    args.push(macroShapeExpansion(part, operands, tq));
  }
  return tq.call(name, args);
}
