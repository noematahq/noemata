import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { ExprKeySelectionInput } from '@noemata/frames-schema/blocks/nodes/expressions/pick/key_selection_schema.ts';
import type { ExpressionInstanceClass } from '../../../runtime/expressions/expression_instance.ts';
import { pipedExpression } from '../piped_expression.ts';

/** An instance class that resolves `from` and keeps the keys that `select` accepts. */
export function keySelectionExpression(
  select: (key: string, keys: ReadonlySet<string>) => boolean,
): ExpressionInstanceClass<ExprKeySelectionInput, Record<string, unknown>> {
  return pipedExpression({
    read: (input: ExprKeySelectionInput) => ({ from: input.from, props: input.keys }),
    // The default `sameProps` compares the listed keys, so a re-created
    // `keys` array with the same keys does not re-run the selection.
    project: (listed, value) => {
      const keys = new Set<string>(listed);
      return Object.fromEntries(
        Object.entries(isPlainObject(value) ? value : {}).filter(([key]) => select(key, keys)),
      );
    },
  });
}
