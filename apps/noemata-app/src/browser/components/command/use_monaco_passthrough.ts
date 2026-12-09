import { useSyncExternalStore } from 'react';
import {
  useMonacoPassthrough,
  type PassthroughKeybinding,
} from '../../editor/monaco_passthrough.ts';
import type { CommandStore } from './command_store.ts';

/**
 * Frees every globally-reserved command shortcut from Monaco so it fires while
 * the user is typing in the editor instead of being swallowed by a colliding
 * editor binding (e.g. ⌘L → `expandLineSelection`).
 *
 * The set is exactly the commands that opt into `allowInEditable` — the same
 * flag that lets them fire over an input/textarea — so a single switch governs
 * both barriers a global shortcut must clear inside the editor.
 */
export function useMonacoCommandPassthrough(store: CommandStore): void {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);

  const keybindings: PassthroughKeybinding[] = [];
  for (const command of snapshot.commands.values()) {
    if (command.allowInEditable && command.shortcut) {
      keybindings.push(command.shortcut);
    }
  }

  useMonacoPassthrough(keybindings);
}
