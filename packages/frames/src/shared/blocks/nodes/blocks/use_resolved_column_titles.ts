import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { BlockText } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import { useResolvedExpressions } from '../../runtime/hooks/use_resolved_expressions.ts';

/** A column as {@link useResolvedColumnTitles} reads it: the shorthand string, or an object with an optional `title`. */
type TitledColumn = string | { title?: ExpressibleString | BlockText };

/** The parts whose resolved text, joined, is the plain text of a title. */
function titleTextParts(title: ExpressibleString | BlockText): unknown[] {
  if (typeof title !== 'object' || !('@block/text' in title)) {
    return [title];
  }
  const input = title['@block/text'];
  if (typeof input !== 'object' || isExpression(input)) {
    return [input];
  }
  const body = input.text;
  if (!Array.isArray(body)) {
    return [body];
  }
  return body.map((span) => (typeof span === 'object' && !isExpression(span) ? span.text : span));
}

/**
 * Each column's `title` resolved to the string it names, positionally per group
 * — `@block/table` passes one group, `@block/kv` one per section. A
 * `@block/text` title resolves to the text it renders, with spans joined.
 *
 * Positional rather than a rebuilt column, because a title is only ever *read*
 * as text (a header, a filter pill's label) and never handed on: substituting it
 * into the column would mean four resolved variants of `CellColumn` to say one
 * optional field is now a string.
 *
 * `undefined` at a position means the column authored no title — the caller
 * falls back to the label the displayed column declares, then the column key. A
 * title that resolves to a non-string takes that same fallback rather than
 * being asserted into place: a header is presentation, and `[object Object]`
 * is worse than the declared name. Numbers are the exception, since a
 * `@block/text` may render one.
 */
export function useResolvedColumnTitles(
  groups: ReadonlyArray<ReadonlyArray<TitledColumn>>,
): Array<Array<string | undefined>> {
  return useResolvedExpressions(
    (collect) => {
      const plans = groups.map((columns, groupIndex) =>
        columns.map((column, index) =>
          typeof column === 'string' || column.title === undefined
            ? undefined
            : titleTextParts(column.title).map((part, partIndex) =>
                collect(part, `${groupIndex}.${index}.title.${partIndex}`),
              ),
        ),
      );
      return (resolved) =>
        plans.map((group) =>
          group.map((parts) => {
            if (parts === undefined) {
              return undefined;
            }
            const texts = parts.map((rebuild) => rebuild(resolved));
            return texts.every((text) => typeof text === 'string' || typeof text === 'number')
              ? texts.join('')
              : undefined;
          }),
        );
    },
    [groups],
  );
}
