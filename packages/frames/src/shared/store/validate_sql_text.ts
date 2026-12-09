import { escapePointerSegment } from '@noemata/cwd/json';
import {
  findQueryBodyInterpolations,
  QUERY_BODY_EXPRESSIONS,
} from '../blocks/nodes/expressions/query/sql_text_interpolation.ts';
import type { SourceDocument } from '../document/source_document.ts';
import type { DocumentIssue } from './frame_store_errors.ts';

/**
 * Reports `@expr/handlebars` and `@expr/cel` in query SQL fields and paired-query
 * backgrounds. These expressions insert context values into SQL text. Bind
 * query values as `{name:Type}` parameters instead.
 */
export function validateSQLText(
  document: Pick<SourceDocument<unknown>, 'getFragments'>,
): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  for (const [fragmentPointer, fragment] of document.getFragments()) {
    for (const [key, input] of Object.entries(fragment)) {
      if (!QUERY_BODY_EXPRESSIONS.has(key)) {
        continue;
      }
      const pointer = `${fragmentPointer}/${escapePointerSegment(key)}`;
      for (const found of findQueryBodyInterpolations(input, pointer)) {
        issues.push({
          kind: 'sql_text_interpolation',
          message:
            `\`${found.expression}\` inserts values into SQL text. Bind each value as a ` +
            `{name:Type} parameter instead, e.g. \`Route = {route:String}\` with \`route\` ` +
            `in the block context.`,
          pointer: found.pointer,
        });
      }
    }
  }
  return issues;
}
