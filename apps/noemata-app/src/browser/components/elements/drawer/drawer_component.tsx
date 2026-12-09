import { Box, Heading } from '@chakra-ui/react';
import { useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementDrawer } from '@noemata/frames/shared/blocks/nodes/blocks/drawer/drawer_element.ts';
import { SIZE_TO_WIDTH } from '../util/size.ts';
import { useEnterTransition } from '../util/use_enter_transition.ts';
import { ElevatedSurfaceContext } from '../elevated_surface_context.tsx';
import { TintedSurfaceContext } from '../tinted_surface.ts';
import { DrawerBoundaryContext } from './drawer_boundary_context.tsx';
import { DrawerDepthContext } from './drawer_depth_context.tsx';
import { FlyoutPanel, FlyoutShell } from './flyout_panel.tsx';
import { useEscapeToClose } from './use_escape_to_close.ts';
import { useDrawerCascadeLayout } from './drawer_layout.ts';
import { useDrawerStore } from './drawer_store_context.tsx';
import { DrawerTargetContext } from './drawer_target_context.tsx';

interface DrawerPanelProps {
  id: string;
  title: ReactNode;
  description: ReactNode;
  depth: number;
  rightOffset: string;
  panelWidth: string;
  skipEnter: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** One drawer of the cascade: a {@link FlyoutPanel} that transitions into place unless `skipEnter`. */
function DrawerPanel({
  id,
  title,
  description,
  depth,
  rightOffset,
  panelWidth,
  skipEnter,
  onClose,
  children,
}: DrawerPanelProps) {
  const entered = useEnterTransition(skipEnter);

  return (
    <FlyoutPanel
      id={id}
      title={
        <Heading as="h2" size="lg">
          {title}
        </Heading>
      }
      description={description}
      width={panelWidth}
      rightOffset={rightOffset}
      bordered={depth > 0}
      entered={entered}
      closeLabel="Close drawer"
      onClose={onClose}
    >
      <Box px="xl" py="lg" flex="1" overflow="auto">
        {children}
      </Box>
    </FlyoutPanel>
  );
}

interface DrawerCascadeShellProps {
  cascadeWidth: string;
  children: ReactNode;
}

/**
 * Owns the cascade container: a {@link FlyoutShell} that grows leftward as
 * deeper drawers register. Provides its DOM node as the portal target so deeper
 * drawers can drop their panels in as flat siblings of the root panel.
 *
 * Anchoring follows {@link DrawerBoundaryContext}: with a boundary element the
 * cascade portals into it and positions absolutely (e.g. clipped to the frame
 * detail region); with none it portals to `document.body` and pins to the
 * viewport (e.g. opened from the notebook panel).
 */
function DrawerCascadeShell({ cascadeWidth, children }: DrawerCascadeShellProps) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const boundary = useContext(DrawerBoundaryContext);

  return (
    <FlyoutShell ref={setTarget} width={cascadeWidth} boundary={boundary}>
      <DrawerTargetContext.Provider value={target}>{children}</DrawerTargetContext.Provider>
    </FlyoutShell>
  );
}

export const DrawerComponent: ComponentElement<ElementDrawer> = (props) => {
  const { id, size, open, setOpen } = props;
  const { title, description, body } = props.children ?? {};

  const depth = useContext(DrawerDepthContext);
  const targetFromContext = useContext(DrawerTargetContext);
  const store = useDrawerStore();
  const isRoot = depth === 0;

  const panelWidth = SIZE_TO_WIDTH[size];
  const { rightOffset, cascadeWidth, isTopmost } = useDrawerCascadeLayout(depth, panelWidth);

  useEffect(() => {
    if (!open) {
      return;
    }
    const prev = store.peek(depth);
    if (prev && prev.id !== id) {
      prev.setOpen(false);
    }
    store.set(depth, { id, setOpen, width: panelWidth });
    return () => {
      // Id-guarded so a stale cleanup cannot drop a freshly-registered sibling
      // that took over this slot.
      if (store.peek(depth)?.id === id) {
        store.delete(depth);
      }
    };
  }, [open, depth, id, setOpen, store, panelWidth]);

  const close = useCallback(() => setOpen(false), [setOpen]);
  useEscapeToClose(open && isTopmost, close);

  if (!open) {
    return null;
  }

  const panel = (
    <DrawerPanel
      id={id}
      title={title}
      description={description}
      depth={depth}
      rightOffset={rightOffset}
      panelWidth={panelWidth}
      skipEnter={isRoot}
      onClose={() => setOpen(false)}
    >
      {/* The drawer body is a `bg.panel` surface, so panels inside it flatten,
          and a tint around the drawer's trigger doesn't reach its content. */}
      <ElevatedSurfaceContext.Provider value={true}>
        <TintedSurfaceContext.Provider value={null}>
          <DrawerDepthContext.Provider value={depth + 1}>{body}</DrawerDepthContext.Provider>
        </TintedSurfaceContext.Provider>
      </ElevatedSurfaceContext.Provider>
    </DrawerPanel>
  );

  if (isRoot) {
    return <DrawerCascadeShell cascadeWidth={cascadeWidth}>{panel}</DrawerCascadeShell>;
  }

  if (!targetFromContext) {
    return null;
  }
  return createPortal(panel, targetFromContext);
};
