/**
 * Whether the clipboard can be written to at all. `navigator.clipboard` is
 * absent outside secure contexts (plain-HTTP on a non-localhost host), where
 * the property access would throw before any promise rejection could fire — so
 * every destination has to check before reaching for it, and say
 * {@link CLIPBOARD_UNAVAILABLE} when it isn't there.
 */
export function isClipboardAvailable(): boolean {
  return navigator.clipboard !== undefined;
}

/** What to tell the user when {@link isClipboardAvailable} is false. */
export const CLIPBOARD_UNAVAILABLE =
  'The clipboard is unavailable outside a secure (HTTPS) context.';
