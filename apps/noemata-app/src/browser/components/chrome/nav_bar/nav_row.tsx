import { Box, Flex, Text } from '@chakra-ui/react';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { FrameLinkOptions } from '../../../pages/frame_detail/frame_url.ts';

/**
 * A row is marked only on the page it names. The router's default also marks
 * every ancestor of the open route, which in a tree would leave every row on
 * the way down marked as the current page.
 *
 * The query is left out of the comparison because every nav target carries the
 * ambient timerange, which would unmark the row as soon as the user panned the
 * window.
 */
const ACTIVE_OPTIONS = { exact: true, includeSearch: false } as const;

/**
 * X offset of the indent guide for depth step `i` — one `md` step per level,
 * landing under the parent row's text so the guide reads as its stem.
 */
function guideOffset(step: number): string {
  return `calc(var(--chakra-spacing-sm) + ${step} * var(--chakra-spacing-md) + 2px)`;
}

export interface NavRowProps {
  icon?: ReactNode;
  label: string;
  /** Indent level; each step indents by one `md` and draws one guide line. */
  depth?: number;
  /** De-emphasize the label further (non-navigable groups, "+N more" affordances). */
  muted?: boolean;
  /**
   * Router target, with path and query apart. `buildLocation` does not split a
   * query out of `to`, so a joined href lands whole in the pathname and the row
   * can never match its own route. Without a target the row is a button driven
   * by `onClick`.
   */
  target?: FrameLinkOptions;
  /**
   * Marks the row although its link does not match the open route: the open
   * route is a section of the row's page.
   */
  current?: boolean;
  /**
   * Control rendered at the row's end — a disclosure toggle. It stays a sibling
   * of the link (never nested inside it) and sits above the link's hit area.
   */
  trailing?: ReactNode;
  onClick?: () => void;
}

/**
 * One navigation row: optional icon, truncated label, indent guides for its
 * depth, and the active marker — which is the row's own segment of its
 * innermost guide, or a gutter bar at depth 0. The active row also gets an
 * emphasized background and full-strength text; other rows use muted text.
 *
 * A row with a target renders a real link stretched over the whole row (so
 * middle-click and open-in-new-tab work) while any `trailing` control stays
 * separately clickable. The router marks the row whose target matches the
 * current route. The `current` prop can mark a row whose target does not match.
 * A row with nowhere to go is never marked.
 */
export function NavRow({
  icon,
  label,
  depth = 0,
  muted,
  target,
  current = false,
  trailing,
  onClick,
}: NavRowProps) {
  const interactiveProps = {
    display: 'flex',
    alignItems: 'center',
    gap: 'sm',
    flex: '1',
    minW: '0',
    // A `<button>` centers its text and takes the arrow cursor by default; the
    // row's `interactive` layer style can't reach past either.
    textAlign: 'start',
    cursor: 'pointer',
    // Stretch the hit area over the whole row without nesting `trailing` inside
    // it, so a disclosure button stays its own control.
    _before: { content: '""', position: 'absolute', inset: 0, borderRadius: 'xs' },
  } as const;

  // The guides and the gutter bar are positioned against the row, not against
  // whatever contains them, so they render the same wherever they sit in it.
  // That lets them live inside the link, the only place `isActive` is available.
  const body = (current: boolean) => (
    <>
      {current ? (
        // Behind the row's content; the row isolates its stacking context so
        // the negative z-index stays above the row's own background.
        <Box position="absolute" inset="0" zIndex={-1} borderRadius="xs" bg="bg.emphasized" />
      ) : null}
      {Array.from({ length: depth }, (_, step) => {
        const marks = current && step === depth - 1;
        return (
          <Box
            key={step}
            position="absolute"
            top="0"
            bottom="0"
            left={guideOffset(step)}
            width={marks ? '2px' : '1px'}
            backgroundColor={marks ? 'brand.solid' : 'border'}
          />
        );
      })}
      {current && depth === 0 ? (
        <Box
          position="absolute"
          left="0"
          insetBlock="xs"
          width="2px"
          borderRadius="full"
          backgroundColor="brand.solid"
        />
      ) : null}
      {icon ? (
        <Box flexShrink={0} display="flex" color={current ? 'fg' : 'fg.muted'}>
          {icon}
        </Box>
      ) : null}
      <Text
        truncate
        flex="1"
        minW="0"
        color={current ? 'fg' : muted ? 'fg.subtle' : 'fg.muted'}
        fontWeight={current ? 'medium' : undefined}
      >
        {label}
      </Text>
    </>
  );

  return (
    <Flex
      position="relative"
      alignItems="center"
      gap="sm"
      paddingRight="sm"
      paddingLeft={`calc(var(--chakra-spacing-sm) + ${depth} * var(--chakra-spacing-md))`}
      borderRadius="xs"
      layerStyle="interactive"
      isolation="isolate"
      color="fg.muted"
      paddingY="xs"
    >
      {target ? (
        <Box asChild {...interactiveProps}>
          <Link
            to={target.to}
            search={target.search}
            activeOptions={ACTIVE_OPTIONS}
            onClick={onClick}
          >
            {({ isActive }) => body(isActive || current)}
          </Link>
        </Box>
      ) : onClick ? (
        <Box asChild {...interactiveProps}>
          <button type="button" onClick={onClick}>
            {body(false)}
          </button>
        </Box>
      ) : (
        // Nowhere to go and nothing to toggle: a waypoint that has to be named
        // for the rows under it to make sense, but is not itself an affordance.
        <Box {...interactiveProps} cursor="default">
          {body(false)}
        </Box>
      )}
      {trailing ? (
        <Box position="relative" flexShrink={0} display="flex">
          {trailing}
        </Box>
      ) : null}
    </Flex>
  );
}
