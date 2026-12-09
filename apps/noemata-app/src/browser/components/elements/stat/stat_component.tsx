import { useMemo } from 'react';
import { Box, HStack, Stack, Text } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementStat } from '@noemata/frames/shared/blocks/nodes/blocks/stat/stat_element.ts';
import type { BlockStatDelta } from '@noemata/frames-schema/blocks/nodes/blocks/stat/stat_schema.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';
import type { Format } from '@noemata/format/format.ts';
import type { ScalarValue } from '@noemata/table/scalar.ts';
import { resolveTextColorToken } from '../util/resolve_color_token.ts';

const EMPTY = '—';

/**
 * Whether the value has nothing to show. Aggregates over an empty range
 * surface as `null`, `NaN` (e.g. `avg`) or `±Infinity` (e.g. `max`/`min`);
 * all render the same empty placeholder — or the authored empty state.
 */
function isEmptyScalar(value: ScalarValue): boolean {
  if (value === null || value === undefined) {
    return true;
  }
  return typeof value === 'number' && !Number.isFinite(value);
}

function formatScalar(value: ScalarValue, format: Format | undefined): string {
  if (isEmptyScalar(value)) {
    return EMPTY;
  }
  if (typeof value === 'number' && format) {
    return getFormatter(format)(value);
  }
  return String(value);
}

interface Delta {
  text: string;
  tone: 'positive' | 'negative' | 'neutral';
}

type Polarity = 'positive' | 'negative' | 'neutral';

/**
 * Map the delta's direction onto a tone through the metric's polarity:
 * `positive` (default) keeps up = good, `negative` flips it (error rates,
 * latencies — a drop is the good direction), `neutral` mutes the judgement.
 */
function applyPolarity(direction: Delta['tone'], polarity: Polarity | undefined): Delta['tone'] {
  if (direction === 'neutral' || polarity === undefined || polarity === 'positive') {
    return direction;
  }
  if (polarity === 'neutral') {
    return 'neutral';
  }
  return direction === 'positive' ? 'negative' : 'positive';
}

function computeDelta(
  value: ScalarValue,
  background: ScalarValue,
  kind: BlockStatDelta,
  polarity: Polarity | undefined,
  format: Format | undefined,
): Delta | null {
  if (typeof value !== 'number' || typeof background !== 'number') {
    return null;
  }
  // An empty value or background (NaN / non-finite) has no meaningful delta.
  if (!Number.isFinite(value) || !Number.isFinite(background)) {
    return null;
  }
  const diff = value - background;
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : '';
  const direction: Delta['tone'] = diff > 0 ? 'positive' : diff < 0 ? 'negative' : 'neutral';
  const tone = applyPolarity(direction, polarity);
  if (kind === 'absolute') {
    // The signed difference in the stat's own unit, formatted like the main
    // number (falling back to the reducer's 'number' default). The magnitude
    // is formatted from |diff| with an explicit sign prefix so every format
    // (currency, bytes, …) gets the same +/− treatment as percent deltas.
    return { text: `${sign}${getFormatter(format ?? 'number')(Math.abs(diff))}`, tone };
  }
  // A nonzero value has no finite relative percentage against a zero background.
  if (background === 0) {
    return value === 0 ? { text: '0%', tone: 'neutral' } : null;
  }
  const pct = (diff / Math.abs(background)) * 100;
  return { text: `${sign}${Math.abs(pct).toFixed(1)}%`, tone };
}

const TONE_COLOR: Record<Delta['tone'], string> = {
  positive: 'fg.success',
  negative: 'fg.error',
  neutral: 'fg.muted',
};

export const StatComponent: ComponentElement<ElementStat> = ({
  children,
  format,
  value,
  color,
  label,
  background,
  compact,
}) => {
  const formattedValue = useMemo(() => formatScalar(value, format), [value, format]);

  const delta = useMemo(
    () =>
      background
        ? computeDelta(
            value,
            background.value,
            background.delta ?? 'relative',
            background.polarity,
            format,
          )
        : null,
    [background, value, format],
  );

  // Swap the value + delta for the empty state. The panel keeps the title, so
  // the tile stays identifiable either way.
  if (children?.empty) {
    return (
      // ~the footprint of the value + delta rows it replaces (40px), so an
      // empty tile doesn't stretch its siblings in a stat row. `width` matches
      // the normal render's `width="full"`: without it the box shrinks to the
      // message and the centred text sits wherever that narrow box starts,
      // rather than centred in the tile.
      <Box minHeight="10" width="full">
        {children.empty}
      </Box>
    );
  }

  return (
    <Stack gap={compact ? 'xs' : 'sm'} alignItems="flex-start" width="full">
      {/* Truncated rather than clipped: a number cut mid-digit reads as a
          different, entirely plausible value ("$614.69" as "$614"), so the
          ellipsis is a correctness affordance, not just polish. */}
      <Text
        fontSize="2xl"
        fontWeight="medium"
        lineHeight="1"
        color={resolveTextColorToken(color)}
        maxWidth="full"
        truncate
      >
        {formattedValue}
      </Text>
      {(delta || label) && (
        <HStack gap="xs" alignItems="baseline" width="full">
          {/* `shorter` so the line box holds the glyph box: at `lineHeight="1"`
              the 10 px text's glyphs are 11 px tall, and the extra pixel is
              scrollable overflow that draws a scrollbar on a card body. */}
          {delta && (
            <Text
              fontSize="xs"
              fontWeight="semibold"
              color={TONE_COLOR[delta.tone]}
              lineHeight="shorter"
              flexShrink="0"
            >
              {delta.text}
            </Text>
          )}
          {label && (
            <Text fontSize="xs" color="fg.muted" lineHeight="shorter" truncate>
              {label}
            </Text>
          )}
        </HStack>
      )}
    </Stack>
  );
};
