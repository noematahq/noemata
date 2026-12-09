import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { SetContextEntry } from '@noemata/frames-schema/blocks/nodes/expressions/set_context/set_context_schema.ts';
import { applyOperator } from '../apply_operator.ts';

/** Apply context-entry operators to the selected source. */
export function rewriteSetContextEntries(
  entries: Record<string, SetContextEntry>,
  from: Expression,
): Record<string, Expression> {
  return Object.fromEntries(
    Object.entries(entries).map(([name, entry]) => [
      name,
      applyOperator(entry as AbstractExpression, from),
    ]),
  );
}
