import { Stack } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { CONTROL_HEIGHT } from '@noemata/ui';

/**
 * Metrics per {@link TypeaheadInputProps.size}. Heights come from
 * `CONTROL_HEIGHT`, so an attached control row mixes this shell with (icon)
 * buttons of the same size: `sm` is the default inline bar and `xl` the
 * command palette's prompt.
 */
const SIZE_STYLES = {
  xs: { h: CONTROL_HEIGHT.xs, paddingX: 'sm', gap: 'sm' },
  sm: { h: CONTROL_HEIGHT.sm, paddingX: 'md', gap: 'sm' },
  xl: { h: CONTROL_HEIGHT.xl, paddingX: 'lg', gap: 'md' },
} as const;

export interface TypeaheadInputProps {
  /** Leading affordance — typically a search `Icon`. */
  startElement?: ReactNode;
  /** Trailing affordance — a loading spinner, clear button, or shortcut hint. */
  endElement?: ReactNode;
  /** The input control itself (a Chakra `Input`, or a custom overlay input). */
  children: ReactNode;
  /** Height/padding tier; see {@link SIZE_STYLES}. */
  size?: keyof typeof SIZE_STYLES;
  /** Recolor the border to the error tone (a failed commit attempt). */
  invalid?: boolean;
}

/**
 * The shared typeahead input shell — a bordered, square (no radius) container
 * with a focus ring and leading/trailing slots. The single input look across
 * the command modal and the search bar: only the framing lives here (height,
 * padding, border, focus), so the control inside can be a plain `Input` or a
 * specialized overlay (the SQL search element's syntax-highlighted input) and
 * still sit at the same metrics everywhere.
 */
export function TypeaheadInput({
  startElement,
  endElement,
  children,
  size = 'sm',
  invalid = false,
}: TypeaheadInputProps) {
  const styles = SIZE_STYLES[size];
  return (
    <Stack
      direction="row"
      alignItems="center"
      gap={styles.gap}
      h={styles.h}
      paddingX={styles.paddingX}
      bg="bg.panel"
      borderRadius="none"
      borderWidth="1px"
      borderColor={invalid ? 'border.error' : 'border'}
      _focusWithin={
        invalid
          ? undefined
          : {
              outlineWidth: '1px',
              outlineStyle: 'solid',
              outlineColor: 'colorPalette.focusRing',
              outlineOffset: '-1px',
            }
      }
      transition="border-color 0.1s"
    >
      {startElement}
      {children}
      {endElement}
    </Stack>
  );
}
