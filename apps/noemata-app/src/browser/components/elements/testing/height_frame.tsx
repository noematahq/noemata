import type { ReactNode } from 'react';
import { Box, Stack, Text } from '@chakra-ui/react';
import { outlineRule } from '../../../ui/rule.ts';

/**
 * A labelled, bordered frame that constrains its child's height. A grid cell is
 * a definite-height box, so these frames stand in for one: a height-filling
 * component (table, plot, …) should fill the frame and scroll/clip its own
 * content, while a content-sized component sizes to itself.
 *
 * The frame is a `flex column` (`minH: 0`, `overflow: hidden`) so a child with
 * `height: 100%` gets a definite-height context to fill, exactly as the real
 * grid cell provides.
 */
function HeightFrame({
  label,
  height,
  resizable = false,
  children,
}: {
  label: string;
  /** Fixed pixel height, or `undefined` for an auto (content-sized) frame. */
  height?: number;
  /** Render a user-resizable frame (drag the bottom edge). */
  resizable?: boolean;
  children: ReactNode;
}) {
  return (
    <Stack gap="xs">
      <Text textStyle="caption">{label}</Text>
      <Box
        height={height !== undefined ? `${height}px` : undefined}
        width="100%"
        minH={resizable ? '120px' : '0'}
        resize={resizable ? 'vertical' : undefined}
        display="flex"
        flexDirection="column"
        overflow="hidden"
        {...outlineRule('border')}
        borderRadius="md"
      >
        {children}
      </Box>
    </Stack>
  );
}

/** Default fixed heights (px) the matrix demonstrates a component at. */
const DEFAULT_HEIGHTS = [96, 200, 400];

/**
 * Renders a component across the height contexts it must handle: several fixed
 * pixel heights (as a fixed grid cell would impose), a user-resizable frame
 * (drag to test fluid sizes), and an auto/content-sized frame (as a
 * stack/row/column would impose).
 *
 * `render` is a factory — called once per frame — because the same element
 * can't be mounted into several frames at once. Pass `() => <ElementStory … />`
 * for block-based components or `() => <FooComponent … />` for direct ones.
 */
export function HeightMatrix({
  render,
  heights = DEFAULT_HEIGHTS,
  resizableHeight = 320,
}: {
  render: () => ReactNode;
  heights?: number[];
  resizableHeight?: number;
}) {
  return (
    <Stack gap="xl" maxW="720px">
      {heights.map((height) => (
        <HeightFrame key={height} label={`Fixed ${height}px`} height={height}>
          {render()}
        </HeightFrame>
      ))}
      <HeightFrame label="Resizable (drag the bottom edge)" height={resizableHeight} resizable>
        {render()}
      </HeightFrame>
      <HeightFrame label="Auto (content-sized, as in a stack/column)">{render()}</HeightFrame>
    </Stack>
  );
}
