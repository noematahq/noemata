import { defineAnimationStyles } from '@chakra-ui/react';

/**
 * Named animations applied via the `animationStyle` prop, composed from
 * Chakra's built-in keyframe tokens and the shared duration/easing scale. Two
 * kinds live here:
 *
 * - `overlay-in` — a subtle scale + fade *entrance* for hand-built floating
 *   panels that mount on open (Chakra's own Popover/Menu/Dialog/Tooltip already
 *   animate through their recipes); `fast` duration, `ease-out` easing.
 * - `reveal` — a plain fade entrance for a full-area scrim or veil, where
 *   `overlay-in`'s scale would read as the *content* moving.
 * - `pulse` — a slow, looping opacity breath for a loading scrim held over
 *   stale content.
 *
 * All are collapsed by the global `_motionReduce` guard in `globalCss`.
 */
export const animationStyles = defineAnimationStyles({
  'overlay-in': {
    description: 'Subtle scale + fade entrance for hand-built popovers and floating panels.',
    value: {
      transformOrigin: 'var(--transform-origin, center)',
      animationName: 'scale-in, fade-in',
      animationDuration: 'fast',
      animationTimingFunction: 'ease-out',
    },
  },
  reveal: {
    description: 'Plain fade entrance for full-area scrims and veils.',
    value: {
      animationName: 'fade-in',
      animationDuration: 'fast',
      animationTimingFunction: 'ease-out',
    },
  },
  pulse: {
    description: 'Slow opacity breathing — for a loading scrim over stale content.',
    value: {
      // Chakra's built-in `pulse` keyframe (opacity). Slower than the token
      // durations (which top out ~0.5s) so it reads as a gentle breath, not a
      // flicker; the global `_motionReduce` guard collapses it.
      animationName: 'pulse',
      animationDuration: '1.6s',
      animationTimingFunction: 'ease-in-out',
      animationIterationCount: 'infinite',
    },
  },
});
