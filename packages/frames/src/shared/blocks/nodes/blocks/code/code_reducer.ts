import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ElementCode } from '@noemata/frames/shared/blocks/nodes/blocks/code/code_element.ts';
import type {
  BlockCodeInput,
  LanguageId,
} from '@noemata/frames-schema/blocks/nodes/blocks/code/code_schema.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';

/**
 * Coerce the resolved `code` value into the string `@element/code`
 * expects. The expression is typed as a string but can resolve to
 * anything at runtime (a ClickHouse `Map` column decodes to a plain
 * object): objects and arrays pretty-print as JSON, other primitives
 * are stringified, and null/undefined stay empty.
 */
function resolveCode(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'object') {
    return JSON.stringify(value, null, 2);
  }
  return String(value);
}

/** Reducer for `@block/code`. */
export default createBlockToElementReducer<BlockCodeInput, ElementCode>((props) => {
  const {
    code: codeProp,
    language: languageProp,
    wrap,
    line_numbers: lineNumbers,
    max_lines: maxLines,
    copy,
  } = typeof props === 'string' || isExpression(props) ? { code: props } : props;

  const [rawCode, language] = useAsyncValue([
    useExpressionValue<string>(codeProp),
    useExpressionValue<LanguageId>(languageProp),
  ]);

  const code = useMemo(() => resolveCode(rawCode), [rawCode]);

  return {
    '@element/code': {
      code: '',
      language: 'plaintext',
      ...(code !== undefined && { code }),
      ...(language !== undefined && { language }),
      ...(wrap !== undefined && { wrap }),
      ...(lineNumbers !== undefined && { lineNumbers }),
      ...(maxLines !== undefined && { maxLines }),
      ...(copy !== undefined && { copy }),
    },
  };
});
