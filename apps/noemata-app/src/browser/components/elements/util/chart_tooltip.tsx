import { Box, HStack, Text } from '@chakra-ui/react';
import { outlineRule } from '../../../ui/rule.ts';

export interface ChartTooltipRow {
  /** Left-hand label. Empty string renders no label (value hugs the right). */
  key: string;
  /**
   * Row identity, when the label isn't unique — two heatmap bands can format to
   * the same text. Defaults to `key`.
   */
  id?: string;
  /** Pre-formatted value string (e.g. `'N/A'`, `'41K · 30%'`). */
  value: string;
  /** Swatch color; omit for no swatch. */
  color?: string;
  /** Bold the row (e.g. the series under the crosshair). */
  emphasized?: boolean;
  /** Dim the value (e.g. a null / "N/A" reading). */
  muted?: boolean;
}

/**
 * Presentational tooltip card shared by every chart: the plot crosshair
 * readout and the hierarchy charts (treemap / pie / donut / arc / sunburst). A
 * dense mono card with an optional header, one `swatch · label … value` row per
 * entry, and an optional footer. Positioning is the caller's job (the crosshair
 * anchors to its line; the hierarchy charts portal to the cursor).
 */
export function ChartTooltip({
  header,
  rows,
  footer,
}: {
  header?: string;
  rows: ChartTooltipRow[];
  footer?: string;
}) {
  return (
    <Box
      bg="bg.panel"
      {...outlineRule('border')}
      borderRadius="md"
      px="sm"
      py="xs"
      fontSize="xs"
      fontFamily="mono"
      color="fg"
      boxShadow="md"
      maxW="240px"
      pointerEvents="none"
    >
      {header !== undefined && (
        <Text color="fg.muted" mb="xs" lineClamp="2" overflowWrap="anywhere" title={header}>
          {header}
        </Text>
      )}
      {rows.map((row) => (
        <HStack key={row.id ?? row.key} gap="lg" justify="space-between">
          <HStack gap="xs" minW="0">
            {row.color !== undefined && (
              <Box boxSize="2" borderRadius="xs" bg={row.color} flexShrink={0} />
            )}
            <Text
              color={row.emphasized ? 'fg' : 'fg.muted'}
              fontWeight={row.emphasized ? 'bold' : 'normal'}
              truncate
            >
              {row.key}
            </Text>
          </HStack>
          <Text
            flexShrink={0}
            minW="12"
            textAlign="end"
            color={row.muted ? 'fg.subtle' : undefined}
            fontWeight={row.emphasized ? 'bold' : 'normal'}
          >
            {row.value}
          </Text>
        </HStack>
      ))}
      {footer !== undefined && (
        <Text color="fg.subtle" mt="xs" wordBreak="break-word">
          {footer}
        </Text>
      )}
    </Box>
  );
}
