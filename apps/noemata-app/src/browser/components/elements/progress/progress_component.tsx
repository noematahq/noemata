import { Box, Grid, Progress as ChakraProgress, Text } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementProgress } from '@noemata/frames/shared/blocks/nodes/blocks/progress/progress_element.ts';
import { resolveColorPalette } from '../util/resolve_color_token.ts';
import { PROGRESS_BAR_MIN_WIDTH, TRACKS_ATTRIBUTE } from '../util/track_children.ts';

/**
 * Label styles for prepend and append. The 16px `short` line height keeps
 * each label on the 4px row grid. A row is as tall as its label or bar,
 * whichever is taller.
 */
const LABEL_STYLE = {
  textStyle: 'sm',
  lineHeight: 'short',
  color: 'fg.muted',
  // A label narrower than its text truncates with an ellipsis.
  minWidth: '0',
  maxWidth: '100%',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
} as const;

/** Columns of a progress bar outside a tracked parent: prepend, bar, append. */
const STANDALONE_COLUMNS = `minmax(0, max-content) minmax(${PROGRESS_BAR_MIN_WIDTH}, 1fr) minmax(0, max-content)`;

/**
 * Fill for a bar whose author picked no colour. Chakra's neutral default
 * paints the range `gray.solid` — pure white in dark mode — so an uncoloured
 * bar read as an unstyled block rather than a measured value. This is the
 * plots' own default series colour, so a bar and a chart on the same page
 * agree. `muted` keeps the neutral fill: an author choosing it asked for a
 * bar that recedes.
 */
const DEFAULT_RANGE_COLOR = 'chart.categorical.1';

/**
 * Fill for the unfilled part of the bar. Chakra's `bg.muted` track sits at
 * 1.07:1 against a card in dark mode (1.10:1 in light), so the bar's extent
 * was invisible and only the filled range read as a shape. `border.emphasized`
 * lifts that to 1.81:1 / 1.48:1 — a defined channel that still recedes behind
 * the range.
 */
const TRACK_COLOR = 'border.emphasized';

export const ProgressComponent: ComponentElement<ElementProgress> = (props) => {
  const { value, color, size, prepend, append } = props;
  const colorPalette = resolveColorPalette(color);
  const chakraSize = size === '2xs' ? 'xs' : size === '2xl' ? 'xl' : size;

  // The parts sit on three columns (prepend, bar, append) whichever of them are
  // present, so an omitted part leaves an empty column. Spacing is padding on
  // the part, not a gap, so an empty column adds no width.
  return (
    <Grid
      {...{ [TRACKS_ATTRIBUTE]: '' }}
      templateColumns={STANDALONE_COLUMNS}
      alignItems="center"
      w="100%"
    >
      {prepend !== undefined && (
        <Text {...LABEL_STYLE} gridColumn="1" paddingEnd="sm">
          {prepend}
        </Text>
      )}
      <Box gridColumn="2" minW={PROGRESS_BAR_MIN_WIDTH}>
        <ChakraProgress.Root value={value} size={chakraSize} colorPalette={colorPalette}>
          <ChakraProgress.Track bg={TRACK_COLOR}>
            {/* An authored colour drives the range through `colorPalette`, so
                only the uncoloured default is painted here. */}
            <ChakraProgress.Range
              bg={colorPalette === undefined && color !== 'muted' ? DEFAULT_RANGE_COLOR : undefined}
            />
          </ChakraProgress.Track>
        </ChakraProgress.Root>
      </Box>
      {append !== undefined && (
        <Text {...LABEL_STYLE} gridColumn="3" justifySelf="end" paddingStart="sm">
          {append}
        </Text>
      )}
    </Grid>
  );
};
