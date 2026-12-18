import { Flex, Text } from '@chakra-ui/react';
import { useContext } from 'react';
import type { ReactNode } from 'react';
import { iconTextStyle } from '@noemata/ui';
import type { WhiteSpace } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type {
  ElementText,
  ElementTextSpan,
} from '@noemata/frames/shared/blocks/nodes/blocks/text/text_element.ts';
import { SingleLineContext } from '../single_line_context.tsx';
import { BoxView } from '../util/box_view.tsx';
import { dimensionStyles } from '../util/dimension.ts';
import { IconText } from '../util/icon_text.tsx';
import { resolveTextColorToken } from '../util/resolve_color_token.ts';

/**
 * Spans carry the color and weight the reducer resolved for them, so they set
 * both themselves and the text around them sets neither. A span left at the
 * `default` tone takes the foreground color it inherits, which is what lets one
 * span stand out inside a line the block coloured `muted`.
 */
function renderSpans(spans: ElementTextSpan[]): ReactNode {
  return spans.map((span, index) => (
    <Text
      // Spans have no identity beyond their position.
      key={index}
      as="span"
      color={resolveTextColorToken(span.color)}
      fontWeight={span.weight}
    >
      {span.text}
    </Text>
  ));
}

/** The values of `white-space` that keep a line from wrapping. */
const NOT_WRAPPING: ReadonlySet<WhiteSpace> = new Set(['nowrap', 'pre']);

/**
 * `@element/text` is a box around text. A sized text takes the size's text
 * style, which sets a line height matched to the font size. `fontSize` alone
 * would keep the line height of the container, so a small text inside a heading
 * (a panel title) sits on the heading's line. An unsized text inherits both.
 *
 * `minW="0"` lets text in a flex row shrink below its longest word. The global
 * `overflow-wrap: break-word` rule can then wrap paths, refs, and JSON strings
 * with no spaces inside the row. Inside {@link SingleLineContext}, a text
 * without an authored `whiteSpace` stays on one line and ends in an ellipsis.
 */
export const TextComponent: ComponentElement<ElementText> = ({
  text,
  size,
  weight,
  whiteSpace: authoredWhiteSpace,
  textOverflow,
  icon,
  subtitle,
  title,
  children,
  ...box
}) => {
  const singleLine = useContext(SingleLineContext);
  const whiteSpace = authoredWhiteSpace ?? (singleLine ? 'nowrap' : undefined);
  const hasSpans = Array.isArray(text);
  const spans: ReactNode = Array.isArray(text) ? renderSpans(text) : text;
  const color = hasSpans ? undefined : box.color;
  const resolvedWeight = hasSpans ? undefined : weight;
  const description = children?.description;

  if (subtitle !== undefined) {
    return (
      <Flex
        direction="column"
        justify="center"
        gap="3xs"
        minW="0"
        {...dimensionStyles(box.width, undefined)}
      >
        <Text
          color={resolveTextColorToken(color)}
          textStyle={size}
          fontWeight={resolvedWeight}
          title={title}
          truncate
        >
          {spans}
        </Text>
        <Text color="fg.muted" textStyle="xs" title={subtitle} truncate>
          {subtitle}
        </Text>
      </Flex>
    );
  }

  const cutOff = { overflowX: 'hidden', textOverflow: textOverflow ?? 'ellipsis' };
  const hasSlots = icon !== undefined || description !== undefined;
  // The slots render a `div`, which a `p` cannot contain. A table header inherits
  // `nowrap` from its cell, so a label beside a slot always ends its own line.
  const layout = hasSlots
    ? {
        as: 'div' as const,
        display: 'flex',
        alignItems: 'flex-start',
        ...(size === undefined ? { gap: 'xs' } : iconTextStyle(size)),
      }
    : {
        as: 'p' as const,
        textStyle: size,
        ...(whiteSpace !== undefined && NOT_WRAPPING.has(whiteSpace) && cutOff),
      };
  return (
    <BoxView
      box={{ ...box, color }}
      fitWidth={box.width === 'auto'}
      fontWeight={resolvedWeight}
      title={title}
      minW="0"
      whiteSpace={whiteSpace}
      {...layout}
    >
      {hasSlots ? (
        <IconText icon={icon} trailing={description} labelProps={cutOff}>
          {spans}
        </IconText>
      ) : (
        spans
      )}
    </BoxView>
  );
};
