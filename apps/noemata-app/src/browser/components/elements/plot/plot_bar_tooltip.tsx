import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Box } from '@chakra-ui/react';
import type * as Plot from '@observablehq/plot';
import { ChartTooltip } from '../util/chart_tooltip.tsx';
import { CursorTooltip } from '../util/cursor_tooltip.tsx';
import { scheduleFrame } from '../util/schedule_frame.ts';
import type { MarkBarBands } from './bar_bands.ts';
import { buildBarGeometry, hitTestBars, indexBarBands } from './bar_hit_test.ts';
import { barTooltipReadout, type BarTooltipContext } from './bar_tooltip_rows.ts';

export interface PlotBarTooltipProps {
  /** The chart's bars, one entry per horizontal bar mark. */
  bands: MarkBarBands[];
  /** The value axis — `x` for a horizontal bar. */
  valueScale: Plot.Scale;
  /** The band axis — `y`. */
  bandScale: Plot.Scale;
  fxScale?: Plot.Scale;
  fyScale?: Plot.Scale;
  context: BarTooltipContext;
}

/** The cursor, in both the overlay's own pixels and the viewport's. */
interface PointerPosition {
  x: number;
  y: number;
  clientX: number;
  clientY: number;
}

/**
 * Hover readout for a categorical `bar_x`: a tooltip at the cursor, and nothing
 * drawn on the chart itself. Sits on top of (but separate from) the Plot SVG —
 * the same arrangement as the crosshair overlay, and the same tooltip card the
 * waffle and hierarchy charts use.
 *
 * It exists because the crosshair is time-axis machinery: it reads (time, value)
 * samples off a continuous x, which a bar banded on `y` has none of. This layer
 * hit-tests bands in pixel space instead, so it works on a `compact` chart (which
 * has no axes at all to read from) and inside facets.
 */
export function PlotBarTooltip({
  bands,
  valueScale,
  bandScale,
  fxScale,
  fyScale,
  context,
}: PlotBarTooltipProps) {
  const [pointer, setPointer] = useState<PointerPosition | null>(null);

  const index = useMemo(() => indexBarBands(bands), [bands]);
  const geometry = useMemo(
    () =>
      buildBarGeometry({
        value: valueScale,
        band: bandScale,
        ...(fxScale && { fx: fxScale }),
        ...(fyScale && { fy: fyScale }),
      }),
    [valueScale, bandScale, fxScale, fyScale],
  );

  // A mouse emits `pointermove` faster than the display refreshes, and each one
  // would re-hit-test and re-render the readout. Keep only the latest position
  // and flush it once a frame, as the crosshair overlay does.
  const pending = useRef<PointerPosition | null>(null);
  const cancelFrame = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelFrame.current?.(), []);

  const onPointerMove = (event: ReactPointerEvent) => {
    const rect = event.currentTarget.getBoundingClientRect();
    pending.current = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      clientX: event.clientX,
      clientY: event.clientY,
    };
    cancelFrame.current ??= scheduleFrame(() => {
      cancelFrame.current = null;
      setPointer(pending.current);
    });
  };

  const onPointerOut = () => {
    // Drop the queued frame too, or the last in-chart position flushes back and
    // re-shows the readout for a bar the pointer has already left.
    cancelFrame.current?.();
    cancelFrame.current = null;
    pending.current = null;
    setPointer(null);
  };

  const hit = pointer === null ? null : hitTestBars(index, geometry, pointer.x, pointer.y);

  // The pointer moves every frame; what it is *over* changes far more rarely.
  // Keyed on the hovered band and segment, so crossing a bar rebuilds the card
  // and merely gliding along one re-renders nothing but its position.
  const card = useMemo(() => {
    if (hit === null) {
      return null;
    }
    const readout = barTooltipReadout(hit, context);
    return <ChartTooltip header={readout.header} rows={readout.rows} footer={readout.footer} />;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the hit's identity is its band + segment
  }, [hit?.band, hit?.segment, context]);

  return (
    <Box
      position="absolute"
      inset="0"
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerOut}
      onPointerCancel={onPointerOut}
    >
      {card !== null && pointer !== null && (
        <CursorTooltip clientX={pointer.clientX} clientY={pointer.clientY}>
          {card}
        </CursorTooltip>
      )}
    </Box>
  );
}
