import { Icon, Menu, Portal } from '@chakra-ui/react';
import { LuChevronRight } from 'react-icons/lu';
import {
  buildInspectActions,
  type InspectAction,
  type InspectActionHosts,
  runInspectAction,
} from './inspect_action.ts';

interface InspectActionsProps extends InspectActionHosts {
  /** Viewport point to anchor the menu at (the click position). */
  at: { x: number; y: number };
  onClose: () => void;
}

/**
 * Contextual actions for the selected blocks. The menu is anchored at the click
 * and uses Chakra's `Menu` with a virtual anchor at the cursor via `getAnchorRect`.
 * The positioner flips or shifts near screen edges. The menu handles outside
 * clicks and `Escape` dismissal. Items and dispatch both come from
 * {@link buildInspectActions}, and selection goes through `Menu.Root`'s
 * `onSelect` (not per-item `onClick`, which double-fires — see the menu gotcha).
 * A submenu is a nested `Menu.Root`, which reports its own selections.
 */
export function InspectActions({ at, onClose, ...hosts }: InspectActionsProps) {
  const actions = buildInspectActions(hosts);

  // A host offering no destination at all (Storybook, headless) gets no menu
  // rather than an empty one.
  if (actions.length === 0) {
    return null;
  }

  return (
    <Menu.Root
      open
      onSelect={(details) => runInspectAction(actions, details.value)}
      onOpenChange={(details) => {
        if (!details.open) {
          onClose();
        }
      }}
      positioning={{
        placement: 'bottom-start',
        getAnchorRect: () => ({ x: at.x, y: at.y, width: 0, height: 0 }),
      }}
    >
      <Portal>
        <Menu.Positioner>
          <Menu.Content borderRadius="none">
            {actions.map((entry) =>
              'items' in entry ? (
                <Menu.Root
                  key={entry.value}
                  positioning={{ placement: 'right-start', gutter: 0 }}
                  onSelect={(details) => runInspectAction(entry.items, details.value)}
                >
                  <Menu.TriggerItem>
                    <Icon size="sm">
                      <entry.icon />
                    </Icon>
                    {entry.label}
                    <Icon size="sm" marginStart="auto">
                      <LuChevronRight />
                    </Icon>
                  </Menu.TriggerItem>
                  <Portal>
                    <Menu.Positioner>
                      <Menu.Content borderRadius="none">
                        {entry.items.map((action) => (
                          <InspectActionItem key={action.value} action={action} />
                        ))}
                      </Menu.Content>
                    </Menu.Positioner>
                  </Portal>
                </Menu.Root>
              ) : (
                <InspectActionItem key={entry.value} action={entry} />
              ),
            )}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

function InspectActionItem({ action }: { action: InspectAction }) {
  return (
    <Menu.Item value={action.value}>
      <Icon size="sm">
        <action.icon />
      </Icon>
      {action.label}
    </Menu.Item>
  );
}
