import { useMemo, type ReactNode } from 'react';
import { Grid, Stack } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementStack } from '@noemata/frames/shared/blocks/nodes/blocks/stack/stack_element.ts';
import type { StackDirection } from '@noemata/frames-schema/blocks/nodes/blocks/stack/stack_schema.ts';
import { STALE_FRAME_ATTRIBUTE, slotBoxSelector } from '../renderer/states/slot_box.ts';
import { dimensionStyles } from '../util/dimension.ts';
import { resolveTintedSurface, surfaceStyles } from '../tinted_surface.ts';
import { TintedSurfaceProvider } from '../tinted_surface_provider.tsx';
import { PROGRESS_COLUMNS, trackChildStyles } from '../util/track_children.ts';

/** Attribute marking a rule the stack renders between two children. */
const STACK_RULE_ATTRIBUTE = 'data-stack-rule';

/**
 * Styles for the rules a stack renders between its children. A rule adds no
 * main-axis size, so the space between two children stays `gap` on either
 * side of it.
 *
 * A child can render no element, or a `StaleFrame` with nothing in it. A rule
 * shows only between rendered children, with no other rule between it and the
 * preceding rendered child.
 */
function dividerStyles(direction: StackDirection) {
  const rule = `[${STACK_RULE_ATTRIBUTE}]`;
  const emptyFrame = `[${STALE_FRAME_ATTRIBUTE}]:empty`;
  const rendered = `:not(${rule}, ${emptyFrame})`;
  // A negative margin cancels the rule's 1px, so the rule adds no main-axis size.
  const line =
    direction === 'column'
      ? { height: '1px', marginBottom: '-1px' }
      : { width: '1px', marginInlineEnd: '-1px' };
  return {
    [`& > ${rule}`]: {
      display: 'none',
      flex: 'none',
      alignSelf: 'stretch',
      justifySelf: 'stretch',
      background: 'border',
      ...line,
    },
    [`& > ${rendered} ~ ${rule}:has(~ ${rendered}):not(${rule} + *, ${rule} + ${emptyFrame} + *)`]:
      {
        display: 'block',
      },
  };
}

/** Returns `children` with a rule before every child after the first. */
function withRules(children: ReactNode[], direction: StackDirection): ReactNode[] {
  const orientation = direction === 'column' ? 'horizontal' : 'vertical';
  return children.flatMap((child, index) =>
    index === 0
      ? [child]
      : [
          <div
            key={`rule-${index}`}
            role="separator"
            aria-orientation={orientation}
            {...{ [STACK_RULE_ATTRIBUTE]: '' }}
          />,
          child,
        ],
  );
}

/** Grid styles for children of a tracked stack. */
const TRACKED_ROW_STYLES = {
  [`${slotBoxSelector('& > *')}, & > [${STALE_FRAME_ATTRIBUTE}]`]: {
    gridColumn: '1 / -1',
    minWidth: 0,
  },
  ...trackChildStyles(1),
} as const;

const JUSTIFY_ITEMS = { start: 'start', center: 'center', end: 'end' } as const;

export const StackComponent: ComponentElement<ElementStack> = (props) => {
  const gap = props.gap ?? 'md';
  const surface = resolveTintedSurface(props.backgroundColor);
  const css = useMemo(() => {
    const divider = props.divider ? dividerStyles(props.direction) : undefined;
    return {
      ...surfaceStyles(surface, { color: props.color }),
      ...(props.tracked && TRACKED_ROW_STYLES),
      ...divider,
    };
  }, [props.divider, props.direction, props.tracked, props.color, surface]);
  const children = (
    <TintedSurfaceProvider surface={surface}>
      {props.divider ? withRules(props.children, props.direction) : props.children}
    </TintedSurfaceProvider>
  );
  if (props.tracked) {
    // Share grid columns among progress children.
    return (
      <Grid
        minW="0"
        {...dimensionStyles(props.width, props.height)}
        templateColumns={PROGRESS_COLUMNS}
        rowGap={gap}
        padding={props.padding}
        justifyItems={props.alignItems === undefined ? undefined : JUSTIFY_ITEMS[props.alignItems]}
        alignContent={props.justifyContent}
        css={css}
      >
        {children}
      </Grid>
    );
  }
  return (
    <Stack
      // A flex item's default `min-width: auto` floors it at its content, so a
      // stack nested in a row (a pair of controls in a panel header) would hold
      // its full intrinsic width and overflow instead of letting its children
      // shrink. Clearing the floor delegates the decision to them: a control
      // that opts into shrinking does, one that doesn't still holds its width.
      minW="0"
      {...dimensionStyles(props.width, props.height)}
      direction={props.direction}
      gap={gap}
      padding={props.padding}
      alignItems={props.alignItems}
      justifyContent={props.justifyContent}
      css={css}
    >
      {children}
    </Stack>
  );
};
