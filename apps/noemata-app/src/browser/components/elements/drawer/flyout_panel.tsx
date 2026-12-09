import { Box, CloseButton, Portal } from '@chakra-ui/react';
import type { ReactNode, Ref, RefObject } from 'react';
import { edgeRule } from '../../../ui/rule.ts';

// Chakra emits the shared `easings.emphasized` token as a global CSS variable.
const EASING = 'var(--chakra-easings-emphasized)';
const DURATION = '0.3s';
const PANEL_TRANSITION = `right ${DURATION} ${EASING}, transform ${DURATION} ${EASING}, opacity ${DURATION} ${EASING}`;
const SHELL_TRANSITION = `width ${DURATION} ${EASING}`;

export interface FlyoutShellProps {
  /** Width of the shell. Changes animate. */
  width: string;
  /**
   * Element that receives the shell portal and anchors its right edge. `null`
   * uses `document.body` and the viewport.
   */
  boundary: RefObject<HTMLElement | null> | null;
  /** Ref to the shell element, used as a portal target for additional panels. */
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

/**
 * Contains one or more {@link FlyoutPanel}s. The shell is anchored to the
 * right edge, slides in on mount, and animates width changes.
 */
export function FlyoutShell({ width, boundary, ref, children }: FlyoutShellProps) {
  return (
    <Portal container={boundary ?? undefined}>
      <Box
        ref={ref}
        position={boundary ? 'absolute' : 'fixed'}
        top="0"
        bottom="0"
        right="0"
        width={width}
        boxShadow="lg"
        zIndex="popover"
        transition={SHELL_TRANSITION}
        animationName="slide-from-right-full, fade-in"
        animationDuration={DURATION}
        animationTimingFunction={EASING}
      >
        {children}
      </Box>
    </Portal>
  );
}

export interface FlyoutPanelProps {
  /** Prefix used to form the dialog's title and description element IDs. */
  id: string;
  /** Dialog heading. */
  title: ReactNode;
  /** Content below the heading and referenced by `aria-describedby`. */
  description?: ReactNode;
  /** Header content below the title and description, above the body. */
  header?: ReactNode;
  width: string;
  /** Distance from the shell's right edge to the panel. Use `0` for the frontmost panel. */
  rightOffset?: string;
  /** Adds a start border when the panel is stacked beside another panel. */
  bordered?: boolean;
  /** Set to `false` to render the panel beyond the right edge before its entrance transition. */
  entered?: boolean;
  closeLabel: string;
  onClose(): void;
  children: ReactNode;
}

/**
 * Renders a `bg.panel` dialog with a fixed heading area, optional description
 * and header content, a close button, and a rule above the body. The body is a
 * flex column; children lay out their own padding and scrolling.
 */
export function FlyoutPanel({
  id,
  title,
  description,
  header,
  width,
  rightOffset = '0',
  bordered = false,
  entered = true,
  closeLabel,
  onClose,
  children,
}: FlyoutPanelProps) {
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;
  return (
    <Box
      role="dialog"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      position="absolute"
      top="0"
      bottom="0"
      right={rightOffset}
      width={width}
      bg="bg.panel"
      css={{ '--surface': '{colors.bg.panel}' }}
      color="fg"
      borderInlineStartWidth={bordered ? '1px' : undefined}
      borderInlineStartStyle="solid"
      borderInlineStartColor="border"
      display="flex"
      flexDirection="column"
      transform={entered ? 'translateX(0)' : `translateX(${width})`}
      opacity={entered ? 1 : 0}
      transition={PANEL_TRANSITION}
    >
      {/* The body scrolls beneath the fixed header. */}
      <Box px="xl" py="lg" flex="0 0 auto" position="relative" {...edgeRule('bottom', 'border')}>
        <Box id={titleId} pr="2xl" minW="0">
          {title}
        </Box>
        {description ? (
          <Box id={descriptionId} mt="xs" minW="0">
            {description}
          </Box>
        ) : null}
        {header ? <Box mt="md">{header}</Box> : null}
        <CloseButton
          size="xs"
          position="absolute"
          top="sm"
          insetEnd="sm"
          onClick={onClose}
          aria-label={closeLabel}
        />
      </Box>
      <Box flex="1" minH="0" display="flex" flexDirection="column">
        {children}
      </Box>
    </Box>
  );
}
