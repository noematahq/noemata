import { Box, HStack, Text, type TextProps } from '@chakra-ui/react';

export interface LegendEntry {
  /** The value the swatch keys, which legend actions and filters use. */
  label: string;
  /** The displayed text, with any prefix shared by every entry removed. */
  text: string;
  color: string;
}

/** A legend entry's displayed text, with the full label on hover when they differ. */
export function LegendEntryText({ entry, ...props }: { entry: LegendEntry } & TextProps) {
  return (
    <Text fontSize="xs" title={entry.text === entry.label ? undefined : entry.label} {...props}>
      {entry.text}
    </Text>
  );
}

/** One swatch + label row of a {@link LegendStrip}; reusable by bespoke strips. */
export function LegendStripEntry({ entry }: { entry: LegendEntry }) {
  return (
    <HStack gap="xs">
      <Box boxSize="3" borderRadius="xs" bg={entry.color} flexShrink={0} />
      <LegendEntryText entry={entry} color="fg.muted" />
    </HStack>
  );
}

/**
 * Horizontal swatch + label strip shared by the chart renderers (`@element/plot`
 * and the radial `@element/arc`). Returns `null` when empty so callers don't
 * need to guard. `justify` defaults to start (plot, above the chart); the radial
 * charts center it below the chart.
 */
export function LegendStrip({
  entries,
  justify = 'flex-start',
}: {
  entries: LegendEntry[];
  justify?: 'flex-start' | 'center';
}) {
  if (entries.length === 0) {
    return null;
  }
  return (
    <HStack gap="md" px="sm" py="xs" flexWrap="wrap" justify={justify}>
      {entries.map((entry) => (
        <LegendStripEntry key={entry.label} entry={entry} />
      ))}
    </HStack>
  );
}
