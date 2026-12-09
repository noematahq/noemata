import type { IconType } from 'react-icons';
import {
  LuBraces,
  LuBug,
  LuCamera,
  LuCopy,
  LuFolderCode,
  LuMessageSquarePlus,
} from 'react-icons/lu';

/**
 * Where each inspect action dispatches to. A handler is absent when the page
 * hosting the renderer offers no destination for it — a `.md` route hosts only
 * the screenshot, since the rest need a block's authored source location and a
 * cell has none. An action with no host is left out of the menu entirely; see
 * {@link buildInspectActions}.
 */
export interface InspectActionHosts {
  onOpenInEditor?: () => void;
  onOpenInDebug?: () => void;
  onCopyScreenshot?: () => void;
  onCopySource?: () => void;
  onAddToChat?: () => void;
}

/** One selectable entry in the inspect menu: how it renders, and what selecting it runs. */
export interface InspectAction {
  /** Stable id the `Menu.Item` carries and `onSelect` reports back. */
  value: string;
  label: string;
  icon: IconType;
  run: () => void;
}

/** A submenu of the inspect menu. */
interface InspectActionGroup {
  /** Identifies the submenu among the menu's entries. */
  value: string;
  label: string;
  icon: IconType;
  items: InspectAction[];
}

type InspectMenuEntry = InspectAction | InspectActionGroup;

/**
 * Returns the actions available on the hosting page. Actions without a handler
 * are omitted. Screenshot and source actions share a "Copy" submenu when both
 * are available; a lone copy action appears directly in the menu.
 */
export function buildInspectActions({
  onOpenInEditor,
  onOpenInDebug,
  onCopyScreenshot,
  onCopySource,
  onAddToChat,
}: InspectActionHosts): InspectMenuEntry[] {
  const copy: InspectAction[] = [
    ...(onCopyScreenshot
      ? [{ value: 'copy-screenshot', label: 'Screenshot', icon: LuCamera, run: onCopyScreenshot }]
      : []),
    ...(onCopySource
      ? [{ value: 'copy-source', label: 'Source', icon: LuBraces, run: onCopySource }]
      : []),
  ];
  return [
    ...(onOpenInEditor
      ? [
          {
            value: 'open-in-editor',
            label: 'Open in editor',
            icon: LuFolderCode,
            run: onOpenInEditor,
          },
        ]
      : []),
    ...(onOpenInDebug ? [{ value: 'debug', label: 'Debug', icon: LuBug, run: onOpenInDebug }] : []),
    ...(copy.length > 1
      ? [{ value: 'copy', label: 'Copy', icon: LuCopy, items: copy }]
      : copy.map((action) => ({ ...action, label: `Copy ${action.label.toLowerCase()}` }))),
    ...(onAddToChat
      ? [
          {
            value: 'add-to-chat',
            label: 'Add to chat',
            icon: LuMessageSquarePlus,
            run: onAddToChat,
          },
        ]
      : []),
  ];
}

/**
 * Runs the action with the selected value. Does nothing when no action has that
 * value. A submenu reports its own selections, so pass its `items`.
 */
export function runInspectAction(entries: readonly InspectMenuEntry[], value: string): void {
  const entry = entries.find((candidate) => candidate.value === value);
  if (entry !== undefined && 'run' in entry) {
    entry.run();
  }
}
