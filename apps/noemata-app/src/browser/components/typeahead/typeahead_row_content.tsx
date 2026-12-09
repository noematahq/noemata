import { Box, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';

export interface TypeaheadRowContentProps {
  /**
   * Leading icon (a category/kind glyph). Rendered `fg.muted` by default;
   * pass `iconColor` for kind-coloured icons (e.g. SQL completion kinds).
   */
  icon?: ReactNode;
  iconColor?: string;
  /**
   * Primary text. A `ReactNode` (not a string) so callers can bold a matched
   * prefix or mix runs without the row needing to know how the label is built.
   */
  label: ReactNode;
  /**
   * Secondary text. Its placement follows `compact`: beside the label, pinned
   * right and muted (one-line rows); or under the label as a caption (two-line
   * rows).
   */
  description?: ReactNode;
  /**
   * Trailing content pinned to the row's end — a shortcut `Kbd`, a `Badge`, or a
   * `Combobox.ItemIndicator`. Laid out in a row with `sm` gaps so multiple
   * trailing affordances align consistently. Sits after `description`.
   */
  endContent?: ReactNode;
  /** Render label + description in the mono font (SQL identifiers, values). */
  mono?: boolean;
  /**
   * One-line layout: label left, description pinned right. The dense form used
   * by the search dropdown and timerange presets. When false (the default),
   * label and description stack as two lines (the command modal).
   */
  compact?: boolean;
}

/**
 * The inner layout of a typeahead option — icon, label, description, and
 * trailing content — with no interactivity, padding, or selection styling of
 * its own.
 *
 * `compact` switches between the two shared densities:
 * - `compact` (one line): `[icon] label … description  [end]`
 * - default (two lines):  `[icon] label              [end]`
 *                         `       description`
 *
 * The host (`TypeaheadRow`) reserves a fixed two-line height for the default
 * density, so a description-less row stays the same height as its neighbours;
 * the row vertically centres this content, so a lone title reads centred.
 *
 * It is presentation-only so it composes inside both a bare interactive row
 * (`TypeaheadRow`, used by the command modal and the search/timerange popovers)
 * and a `Combobox.Item` (the Option element), each of which owns its own padding
 * and selected/hover treatment.
 */
export function TypeaheadRowContent({
  icon,
  iconColor = 'fg.muted',
  label,
  description,
  endContent,
  mono,
  compact = false,
}: TypeaheadRowContentProps) {
  const fontFamily = mono ? 'mono' : undefined;

  return (
    <Stack direction="row" alignItems="center" gap="md" flex="1" minWidth={0}>
      {icon != null && (
        <Box color={iconColor} flexShrink={0} display="flex" alignItems="center">
          {icon}
        </Box>
      )}
      {compact ? (
        <>
          <Text truncate fontFamily={fontFamily} flex="1" minWidth={0}>
            {label}
          </Text>
          {description != null && (
            <Text
              textStyle="caption"
              fontFamily={fontFamily}
              flexShrink={0}
              truncate
              maxWidth="50%"
            >
              {description}
            </Text>
          )}
        </>
      ) : (
        <Stack flex="1" gap="xs" minWidth={0}>
          <Text truncate fontFamily={fontFamily}>
            {label}
          </Text>
          {description != null && (
            <Text textStyle="caption" truncate fontFamily={fontFamily}>
              {description}
            </Text>
          )}
        </Stack>
      )}
      {endContent != null && (
        <Stack direction="row" alignItems="center" gap="sm" flexShrink={0}>
          {endContent}
        </Stack>
      )}
    </Stack>
  );
}
