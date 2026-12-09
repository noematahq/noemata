import { Box, Stack, Text } from '@chakra-ui/react';

/** A figure's label and formatted value. */
export interface StatTile {
  label: string;
  value: string;
  /** A secondary line below the value. */
  detail?: string;
}

/** Shows figures in a row of tiles that wraps on narrow widths. */
export function StatTiles({ stats }: { stats: readonly StatTile[] }) {
  return (
    <Box
      display="grid"
      gridTemplateColumns="repeat(auto-fill, minmax(7rem, 1fr))"
      columnGap="lg"
      rowGap="sm"
    >
      {stats.map(({ label, value, detail }) => (
        <Stack key={label} gap="none" minW="0">
          <Text textStyle="label" color="fg.muted" truncate>
            {label}
          </Text>
          <Text fontSize="md" fontWeight="semibold" fontVariantNumeric="tabular-nums" truncate>
            {value}
          </Text>
          {detail === undefined ? null : (
            <Text fontSize="xs" color="fg.muted" truncate>
              {detail}
            </Text>
          )}
        </Stack>
      ))}
    </Box>
  );
}
