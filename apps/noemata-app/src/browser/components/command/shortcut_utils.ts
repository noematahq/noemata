import type { Shortcut } from './command_types.ts';

/**
 * Checks whether a `KeyboardEvent` matches a `Shortcut` descriptor.
 */
// TODO:  event.key.toLowerCase() + event.shiftKey + event.metaKey + event.ctrlKey + event.altKey
export function matchesShortcut(event: KeyboardEvent, shortcut: Shortcut): boolean {
  if (event.key.toLowerCase() !== shortcut.key.toLowerCase()) {
    return false;
  }
  if (shortcut.meta && !(event.metaKey || event.ctrlKey)) {
    return false;
  }
  if (!shortcut.meta && (event.metaKey || event.ctrlKey)) {
    return false;
  }
  if (!!shortcut.shift !== event.shiftKey) {
    return false;
  }
  if (!!shortcut.alt !== event.altKey) {
    return false;
  }
  return true;
}

/**
 * Formats a `Shortcut` for display, e.g. `"⌘K"` or `"⌥⇧P"`.
 */
export function formatShortcut(shortcut: Shortcut): string {
  const parts: string[] = [];
  if (shortcut.meta) {
    parts.push('⌘');
  }
  if (shortcut.alt) {
    parts.push('⌥');
  }
  if (shortcut.shift) {
    parts.push('⇧');
  }
  parts.push(shortcut.key.toUpperCase());
  return parts.join('');
}
