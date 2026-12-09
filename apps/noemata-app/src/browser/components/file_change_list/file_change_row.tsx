import { Accordion, Box, HStack } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuChevronRight } from 'react-icons/lu';
import { edgeRule, overlayRule } from '../../ui/rule.ts';
import { treeContentStart, treeIndent } from './tree_indent.ts';

/** Row spacing and text size for a page column (`md`) or narrow panel (`sm`). */
export type FileChangeSize = 'sm' | 'md';

/**
 * Lists file rows and shows the detail for at most one row at a time.
 * `openPath` names the open row, or is `null` when all rows are closed.
 */
export function FileChangeRowList({
  openPath,
  onOpen,
  children,
  ...rest
}: {
  openPath: string | null;
  /** Sets the path whose detail is shown, or `null` to show none. */
  onOpen: (path: string | null) => void;
  children: ReactNode;
} & Omit<Accordion.RootProps, 'value' | 'onValueChange' | 'children'>) {
  return (
    <Accordion.Root
      collapsible
      lazyMount
      unmountOnExit
      gap="none"
      value={openPath === null ? [] : [openPath]}
      onValueChange={(details) => onOpen(details.value[0] ?? null)}
      {...rest}
    >
      {children}
    </Accordion.Root>
  );
}

/**
 * Renders a row whose header toggles `detail`, with a separate control before
 * the header and separate actions beside it. The open row is filled and has a
 * bar on its leading edge. In a tree, `leading` stays at the row's start, the
 * header is indented by `depth`, and the detail starts after the header's
 * chevron slot.
 */
export function FileChangeRow({
  path,
  open,
  size,
  depth,
  leading,
  header,
  actions,
  detail,
}: {
  path: string;
  open: boolean;
  size: FileChangeSize;
  /** The row's indent level in a tree, or `null` in a flat list. A tree row has no chevron. */
  depth: number | null;
  /** A control before the header, such as a checkbox. It does not toggle the row. */
  leading?: ReactNode;
  header: ReactNode;
  actions: ReactNode;
  /** Content shown under the row when it is open. It is mounted when the row opens. */
  detail: ReactNode;
}) {
  return (
    // Monaco's positioned layers in `detail` cover inset shadows, so draw the rule above them.
    <Accordion.Item value={path} {...overlayRule(edgeRule('bottom', 'border'))}>
      <HStack
        position="relative"
        colorPalette="blue"
        gap={size}
        paddingY="xs"
        paddingX={size}
        layerStyle="interactive"
        bg={open ? 'bg.muted' : undefined}
        {...(open ? edgeRule('bottom', 'border') : {})}
        // Draw the open row's leading bar above the list frame.
        _before={
          open
            ? {
                content: '""',
                position: 'absolute',
                insetY: '0',
                insetStart: '0',
                width: '2px',
                bg: 'colorPalette.solid',
                pointerEvents: 'none',
                zIndex: 2,
              }
            : undefined
        }
      >
        {leading === undefined || leading === null ? null : (
          <HStack position="relative" zIndex="1" flexShrink={0}>
            {leading}
          </HStack>
        )}
        <Accordion.ItemTrigger
          position="static"
          flex="1"
          minW="0"
          marginStart={depth === null ? undefined : treeIndent(depth, size)}
          gap={size}
          textStyle={size === 'sm' ? 'label' : undefined}
          // The row has the hover fill, so the trigger has none of its own.
          bg="transparent"
          _hover={{ bg: 'transparent' }}
          _active={{ bg: 'transparent' }}
          _after={{ content: '""', position: 'absolute', inset: '0' }}
        >
          {depth === null ? (
            // Points right when closed and down when open, like the publish page's section toggles.
            <Accordion.ItemIndicator _open={{ rotate: '90deg' }}>
              <LuChevronRight />
            </Accordion.ItemIndicator>
          ) : (
            <Box boxSize="4" flexShrink={0} />
          )}
          {header}
        </Accordion.ItemTrigger>
        <HStack position="relative" zIndex="1" gap={size} flexShrink={0}>
          {actions}
        </HStack>
      </HStack>
      {/* Isolated, so Monaco's z-indexed layers stay below the overlay rules. */}
      <Accordion.ItemContent isolation="isolate">
        {depth === null ? (
          detail
        ) : (
          <Box paddingStart={treeContentStart(depth + 1, size)}>{detail}</Box>
        )}
      </Accordion.ItemContent>
    </Accordion.Item>
  );
}
