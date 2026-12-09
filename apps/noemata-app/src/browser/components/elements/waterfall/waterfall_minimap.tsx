import { useCallback, useEffect, useRef, useState } from 'react';
import { Box } from '@chakra-ui/react';
import { createCssColorResolver } from '../util/resolve_css_color.ts';
import { scheduleFrame } from '../util/schedule_frame.ts';
import { useDimensions } from '../util/use_dimensions.ts';
import type { WaterfallRow } from './waterfall.ts';
import { resolveHeader } from './waterfall.ts';
import type { WaterfallColors } from './waterfall_color.ts';
import type { WaterfallViewport } from './use_waterfall_viewport.ts';

const MAX_BAR_HEIGHT = 12;
const EDGE_ZONE = 6;

export interface WaterfallMinimapProps {
  rows: WaterfallRow[];
  minStart: number;
  maxEnd: number;
  /** Span fills, so the overview reads in the same colours as the rows. */
  colors: WaterfallColors;
  viewport: WaterfallViewport;
  onViewportChange: (start: number, end: number) => void;
  onZoom: (factor: number, anchor: number) => void;
  height?: number;
}

type DragMode = 'pan' | 'resize-left' | 'resize-right';

/**
 * Overview minimap showing all rows as thin bars on a canvas.
 * Renders a draggable/resizable viewport selector overlay on top.
 */
export function WaterfallMinimap({
  rows,
  minStart,
  maxEnd,
  colors,
  viewport,
  onViewportChange,
  onZoom,
  height = 48,
}: WaterfallMinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Track the container's laid-out size via the shared `useDimensions` hook
  // (ResizeObserver + pre-paint `useLayoutEffect`), the same primitive the
  // chart area, plot, and treemap use. The canvas fills the container, so its
  // measured size drives the backing-store dimensions — without this the draw
  // effect can size the canvas to 0 on the first frame (before flex layout
  // resolves) and never redraw.
  const {
    ref: containerRef,
    width: canvasWidth,
    height: canvasHeight,
  } = useDimensions<HTMLDivElement>();
  const dragging = useRef<{
    mode: DragMode;
    startX: number;
    startViewStart: number;
    startViewEnd: number;
  } | null>(null);
  const [cursor, setCursor] = useState<string>('grab');

  const totalSpan = maxEnd - minStart || 1;

  const getTimeFromX = useCallback(
    (clientX: number) => {
      const container = containerRef.current;
      if (!container) return minStart;
      const rect = container.getBoundingClientRect();
      const ratio = (clientX - rect.left) / rect.width;
      return minStart + ratio * totalSpan;
    },
    [minStart, totalSpan],
  );

  const getXFromTime = useCallback(
    (time: number) => {
      const container = containerRef.current;
      if (!container) return 0;
      const rect = container.getBoundingClientRect();
      return ((time - minStart) / totalSpan) * rect.width;
    },
    [minStart, totalSpan],
  );

  /**
   * Draw all row bars onto the canvas. Uses DPR scaling for crisp
   * rendering on Retina displays. Colors are resolved from CSS
   * variables via a throwaway DOM element (canvas can't use `var()`).
   */
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Canvas 2D can't read a `var(…)`, so the tokens resolve against the
    // container's own cascade — memoized, since rows share header colours.
    const resolve = createCssColorResolver(container);
    const resolveColor = (color: string): string => resolve(color) ?? color;

    if (canvasWidth === 0) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvasWidth * dpr;
    canvas.height = canvasHeight * dpr;
    ctx.scale(dpr, dpr);

    const w = canvasWidth;
    const h = canvasHeight;

    const bgColor = resolveColor('var(--chakra-colors-bg-muted)');
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, w, h);

    const rowCount = rows.length || 1;
    const slotHeight = h / rowCount;
    const barHeight = Math.max(1, Math.min(MAX_BAR_HEIGHT, slotHeight));

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const event = row.event;
      const x = ((event.start - minStart) / totalSpan) * w;
      const barW = Math.max(1, ((event.end - event.start) / totalSpan) * w);
      const y = i * slotHeight + (slotHeight - barHeight) / 2;
      const header = resolveHeader(event.header);
      // Only a `var(…)` needs the probe. A colour scale answers in `rgb()`
      // already, and a continuous ramp gives a distinct one per span — probing
      // those would force a style recalc per row on every redraw.
      const fill = colors.spanCanvasFill(header.color);
      ctx.fillStyle = fill.startsWith('var(') ? resolveColor(fill) : fill;
      ctx.globalAlpha = 0.8;
      ctx.fillRect(x, y, barW, barHeight);
    }
    ctx.globalAlpha = 1;
  }, [rows, minStart, maxEnd, colors, totalSpan, canvasWidth, canvasHeight, containerRef]);

  /**
   * Updates cursor style based on mouse position relative to the viewport
   * edges (resize zones) and interior (grab) or exterior (click-to-center).
   */
  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (dragging.current) return;
      const container = containerRef.current;
      if (!container) return;

      const rect = container.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;

      const vpLeftX = getXFromTime(viewport.viewStart);
      const vpRightX = getXFromTime(viewport.viewEnd);

      if (Math.abs(mouseX - vpLeftX) <= EDGE_ZONE) {
        setCursor('ew-resize');
      } else if (Math.abs(mouseX - vpRightX) <= EDGE_ZONE) {
        setCursor('ew-resize');
      } else {
        const t = getTimeFromX(e.clientX);
        if (t >= viewport.viewStart && t <= viewport.viewEnd) {
          setCursor('grab');
        } else {
          setCursor('pointer');
        }
      }
    },
    [viewport, getTimeFromX, getXFromTime],
  );

  /**
   * Begins a drag interaction. Near viewport edges → resize mode.
   * Inside viewport → pan mode. Outside viewport → click-to-center.
   */
  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const container = containerRef.current;
      if (!container) return;

      const rect = container.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;

      const vpLeftX = getXFromTime(viewport.viewStart);
      const vpRightX = getXFromTime(viewport.viewEnd);

      let mode: DragMode;

      if (Math.abs(mouseX - vpLeftX) <= EDGE_ZONE) {
        mode = 'resize-left';
      } else if (Math.abs(mouseX - vpRightX) <= EDGE_ZONE) {
        mode = 'resize-right';
      } else {
        const t = getTimeFromX(e.clientX);
        if (t >= viewport.viewStart && t <= viewport.viewEnd) {
          mode = 'pan';
          setCursor('grabbing');
        } else {
          const vpSpan = viewport.viewEnd - viewport.viewStart;
          onViewportChange(t - vpSpan / 2, t + vpSpan / 2);
          return;
        }
      }

      dragging.current = {
        mode,
        startX: e.clientX,
        startViewStart: viewport.viewStart,
        startViewEnd: viewport.viewEnd,
      };
    },
    [viewport, getTimeFromX, getXFromTime, onViewportChange],
  );

  /**
   * Global mousemove/mouseup handlers for drag and resize to continue beyond
   * the minimap. Viewport updates are coalesced to one per animation frame:
   * mousemove fires several times per frame and each update re-renders every
   * visible waterfall row, so applying them all would thrash the frame rate.
   * We recompute the target viewport on each move but flush it at most once
   * per frame, then flush the final position on mouseup.
   */
  useEffect(() => {
    let cancelFrame: (() => void) | null = null;
    let pending: { start: number; end: number } | null = null;

    const flush = () => {
      cancelFrame = null;
      if (pending) {
        onViewportChange(pending.start, pending.end);
        pending = null;
      }
    };

    const schedule = (start: number, end: number) => {
      pending = { start, end };
      cancelFrame ??= scheduleFrame(flush);
    };

    const onMove = (e: MouseEvent) => {
      const drag = dragging.current;
      if (!drag || !containerRef.current) return;

      const rect = containerRef.current.getBoundingClientRect();
      const dx = e.clientX - drag.startX;
      const dt = (dx / rect.width) * totalSpan;

      switch (drag.mode) {
        case 'pan':
          schedule(drag.startViewStart + dt, drag.startViewEnd + dt);
          break;
        case 'resize-left': {
          const newStart = drag.startViewStart + dt;
          if (newStart < drag.startViewEnd) {
            schedule(newStart, drag.startViewEnd);
          }
          break;
        }
        case 'resize-right': {
          const newEnd = drag.startViewEnd + dt;
          if (newEnd > drag.startViewStart) {
            schedule(drag.startViewStart, newEnd);
          }
          break;
        }
      }
    };

    const onUp = () => {
      dragging.current = null;
      setCursor('grab');
      cancelFrame?.();
      flush();
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      cancelFrame?.();
    };
  }, [totalSpan, onViewportChange]);

  const getTimeFromXRef = useRef(getTimeFromX);
  useEffect(() => {
    getTimeFromXRef.current = getTimeFromX;
  });
  const onZoomRef = useRef(onZoom);
  useEffect(() => {
    onZoomRef.current = onZoom;
  });

  /** Non-passive wheel listener for zoom-on-scroll centered on cursor position. */
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      e.preventDefault();
      const anchor = getTimeFromXRef.current(e.clientX);
      const factor = e.deltaY > 0 ? 1.04 : 1 / 1.04;
      onZoomRef.current(factor, anchor);
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, []);

  const vpLeftPct = ((viewport.viewStart - minStart) / totalSpan) * 100;
  const vpWidthPct = ((viewport.viewEnd - viewport.viewStart) / totalSpan) * 100;

  return (
    <Box
      ref={containerRef}
      w="100%"
      h={`${height}px`}
      position="relative"
      cursor={cursor}
      userSelect="none"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
        }}
      />
      {/* Left dim */}
      <Box
        position="absolute"
        left={0}
        w={`${vpLeftPct}%`}
        top={0}
        bottom={0}
        bg="bg/80"
        pointerEvents="none"
      />
      {/* Right dim */}
      <Box
        position="absolute"
        left={`${vpLeftPct + vpWidthPct}%`}
        right={0}
        top={0}
        bottom={0}
        bg="bg/80"
        pointerEvents="none"
      />
      {/* Viewport border */}
      <Box
        position="absolute"
        left={`${vpLeftPct}%`}
        w={`${vpWidthPct}%`}
        top={0}
        bottom={0}
        borderWidth="1.5px"
        borderColor="border.emphasized"
        boxSizing="border-box"
        pointerEvents="none"
      />
    </Box>
  );
}
