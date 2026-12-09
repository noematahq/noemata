import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { Format } from '@noemata/format/format.ts';
import type {
  ElementText,
  ElementTextSpan,
} from '@noemata/frames/shared/blocks/nodes/blocks/text/text_element.ts';
import { normalizeBlockText } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type {
  BlockTextInput,
  FontWeight,
  Size,
  TextColor,
  TextSpanInput,
  TextSpanProps,
} from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type {
  TextOverflow,
  WhiteSpace,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';
import type { NumberFormatter } from '@noemata/format/format_utils.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import type { AsyncValue, AsyncValues } from '../../../runtime/async_value.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useBranchScope, useKeyedScopes } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { boxElementProps, useBoxValues } from '../box/box_values.ts';
import { positionedIconElement, usePositionedIconValues } from '../icon/positioned_icon.ts';

/** Normalize an entry of a multi-span `text` into `TextSpanProps`. */
function normalizeSpan(span: TextSpanInput): TextSpanProps {
  if (typeof span === 'string' || typeof span === 'number' || isExpression(span)) {
    return { text: span };
  }
  return span;
}

/**
 * Resolve the displayed string. A numeric value is run through the
 * formatter (when one is configured); anything else is coerced to a
 * string and passed through.
 */
function resolveText(
  value: string | number | undefined,
  formatter: NumberFormatter | undefined,
): string {
  if (typeof value === 'number' && formatter !== undefined) {
    return formatter(value);
  }
  return value === undefined ? '' : String(value);
}

type StyleValues = [
  size: Size | undefined,
  weight: FontWeight | undefined,
  format: Format | undefined,
  whiteSpace: WhiteSpace | undefined,
  textOverflow: TextOverflow | undefined,
];

type SpanValues = [
  text: string | number,
  color: TextColor | undefined,
  weight: FontWeight | undefined,
  format: Format | undefined,
];

/** Subscribe to one span's expressible props. */
function useSpanValues(span: TextSpanProps): AsyncValues<SpanValues> {
  return [
    useExpressionValue<string | number>(span.text),
    useExpressionValue<TextColor>(span.color),
    useExpressionValue<FontWeight>(span.weight),
    useExpressionValue<Format>(span.format),
  ];
}

/** Subscribe to every span, each in its own scope keyed by its position. */
function useSpansValues(spans: TextSpanInput[]): AsyncValues<SpanValues>[] {
  const normalized = useMemo(() => spans.map(normalizeSpan), [spans]);
  const keys = normalized.map((_, index) => String(index));
  const scopes = useKeyedScopes(keys);
  return normalized.map((span, index) => scopes.run(keys[index], () => useSpanValues(span)));
}

/**
 * One formatter per entry, rebuilt only when that entry's format changes.
 * `getFormatter` builds an `Intl` formatter per call, which is far more
 * expensive than the formatting itself.
 */
function useFormatters(formats: (Format | undefined)[]): (NumberFormatter | undefined)[] {
  return useMemo(
    () => formats.map((format) => (format === undefined ? undefined : getFormatter(format))),
    formats,
  );
}

/** The block's content channel: one text expression, or one set per span. */
type TextContent =
  | { type: 'text'; text: AsyncValue<string | number> }
  | { type: 'spans'; spans: AsyncValues<SpanValues>[] };

/** Reducer for `@block/text`. */
export default createBlockToElementReducer<BlockTextInput, ElementText>((input) => {
  const props = normalizeBlockText(input);
  const boxValues = useBoxValues(props);
  const iconValues = usePositionedIconValues(props.icon);
  const styleValues: AsyncValues<StyleValues> = [
    useExpressionValue<Size>(props.size),
    useExpressionValue<FontWeight>(props.weight),
    useExpressionValue<Format>(props.format),
    useExpressionValue<WhiteSpace>(props.white_space),
    useExpressionValue<TextOverflow>(props.text_overflow),
  ];

  const body = props.text;
  const content: TextContent = useBranchScope(Array.isArray(body) ? 'spans' : 'text').run(() =>
    Array.isArray(body)
      ? { type: 'spans', spans: useSpansValues(body) }
      : { type: 'text', text: useExpressionValue<string | number>(body) },
  );

  // Unwrap every channel in one call first: `useAsyncValue` weighs a rejection
  // above a pending value only within the call it is given, so unwrapping the
  // channels in stages would suspend on a pending style and never reach a
  // rejected span. The typed unwraps below then cannot throw.
  const channels: AsyncValue<unknown>[] = [...boxValues, ...iconValues, ...styleValues];
  channels.push(...(content.type === 'spans' ? content.spans.flat() : [content.text]));
  useAsyncValue(channels);

  const box = boxElementProps(useAsyncValue(boxValues), props.overflow);
  const icon = positionedIconElement(useAsyncValue(iconValues));
  const [size, weight, format, whiteSpace, textOverflow] = useAsyncValue(styleValues);
  const { color } = box;
  const spanValues =
    content.type === 'spans' ? content.spans.map((span) => useAsyncValue(span)) : [];
  const text = content.type === 'text' ? useAsyncValue(content.text) : undefined;

  // A span takes the block's color, weight, and format where it sets none of
  // its own, so the spans reaching the element are fully resolved and the
  // component applies no inheritance of its own.
  const formatters = useFormatters(
    content.type === 'spans'
      ? spanValues.map(([, , , spanFormat]) => spanFormat ?? format)
      : [format],
  );
  const spans = spanValues.map(([spanText, spanColor, spanWeight], index): ElementTextSpan => {
    const resolvedColor = spanColor ?? color;
    const resolvedWeight = spanWeight ?? weight;
    return {
      text: resolveText(spanText, formatters[index]),
      ...(resolvedColor !== undefined && { color: resolvedColor }),
      ...(resolvedWeight !== undefined && { weight: resolvedWeight }),
    };
  });

  return {
    '@element/text': {
      ...box,
      size: size ?? 'sm',
      color: color ?? 'default',
      width: box.width ?? 'auto',
      ...(weight !== undefined && { weight }),
      ...(whiteSpace !== undefined && { whiteSpace }),
      ...(textOverflow !== undefined && { textOverflow }),
      ...(icon !== undefined && { icon }),
      text: content.type === 'spans' ? spans : resolveText(text, formatters[0]),
      ...(props.description !== undefined && {
        children: {
          description: { '@block/tooltip': { content: props.description, size: size ?? 'sm' } },
        },
      }),
    },
  };
});
