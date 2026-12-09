import { Box } from '@chakra-ui/react';
import { useCallback, useId, type ReactElement } from 'react';
import { BRAND_GRADIENT_STOPS } from './brand_gradient.ts';
import { enclosesArea } from './encloses_area.ts';

/** Marks the shapes the fill layer paints; the CSS below targets this. */
const FILLED_ATTR = 'data-gradient-fill';

/**
 * Fills a line icon (e.g. a `react-icons` Lucide glyph) with the brand gradient
 * while leaving its `currentColor` outline intact — a gradient face + outline,
 * mirroring `AgentIcon`. The gradient is defined in a hidden, zero-size `<svg>`
 * (inline `width`/`height` beat `IconButton`'s `& svg` sizing so it stays
 * collapsed) and referenced from the icon's shapes via CSS, which overrides
 * their `fill="none"` presentation attribute. `objectBoundingBox` units scale it
 * to whatever icon it wraps; the fill opacity lifts in dark mode to stay vivid.
 *
 * Only the shapes that enclose an area are filled (see {@link enclosesArea}), so
 * a glyph's detail strokes stay strokes.
 *
 * The icon renders twice, stacked: a filled, strokeless copy beneath the
 * caller's own untouched copy. Filling in place would let a shape drawn late in
 * the glyph cover the strokes of shapes drawn before it — `LuFolderCode` lists
 * its folder after the two chevrons it encloses, so a filled folder body hides
 * them. Splitting fill from stroke keeps every outline above every fill,
 * whatever order a glyph happens to declare its shapes in.
 *
 * Both copies are positioned so document order settles which paints on top: a
 * positioned element paints above a static one whatever the order, so leaving
 * the stroked copy static would put the absolute fill layer over it. The
 * stroked copy stays in the flow, and so sizes the wrapper the fill layer
 * stretches to — the glyph itself is sized by the caller (`IconButton`'s
 * `& svg` rule, or a wrapping `Icon`) and carries no intrinsic size of its own.
 *
 * The fill only shows while `active` — it is the toggled-on indicator, not a
 * hover affordance — and fades in/out via a `fill-opacity` transition.
 */
export function GradientIcon({
  children,
  active = true,
}: {
  children: ReactElement;
  active?: boolean;
}) {
  const gradientId = `brand-gradient-${useId().replace(/:/g, '')}`;

  // A callback ref, so the marking runs when the glyph mounts (and again if the
  // caller swaps it) rather than on every render.
  const markFillable = useCallback((layer: HTMLDivElement | null) => {
    if (!layer) {
      return;
    }
    for (const shape of layer.querySelectorAll('path, circle, rect, polygon')) {
      if (enclosesArea(shape)) {
        shape.setAttribute(FILLED_ATTR, '');
      }
    }
  }, []);

  return (
    <Box display="inline-flex" flexShrink={0} position="relative">
      {/* The fill layer, out of the flow so it sits exactly under the icon
          above it. `aria-hidden`: the copy in the flow carries the semantics. */}
      <Box
        ref={markFillable}
        aria-hidden
        position="absolute"
        inset="0"
        display="inline-flex"
        css={{
          [`& [${FILLED_ATTR}]`]: {
            fill: `url(#${gradientId})`,
            stroke: 'none',
            fillOpacity: active ? 0.5 : 0,
            _dark: { fillOpacity: active ? 0.65 : 0 },
            transition:
              'fill-opacity var(--chakra-durations-moderate) var(--chakra-easings-ease-out)',
          },
          // The shapes that enclose nothing would otherwise draw their outline
          // a second time, under the copy above.
          [`& :where(path, line, polyline, circle, rect, polygon):not([${FILLED_ATTR}])`]: {
            stroke: 'none',
          },
        }}
      >
        {children}
      </Box>
      <Box position="relative" display="inline-flex">
        {children}
      </Box>
      <svg aria-hidden style={{ position: 'absolute', width: 0, height: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            {BRAND_GRADIENT_STOPS.map((stop) => (
              <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
            ))}
          </linearGradient>
        </defs>
      </svg>
    </Box>
  );
}
