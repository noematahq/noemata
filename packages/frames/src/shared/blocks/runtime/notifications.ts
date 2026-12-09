import { of } from 'rxjs';
import type { Context } from './context/context.ts';
import { createContextKey } from './context/context_key.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useOptionalContext } from './hooks/use_context.ts';

/** A message raised when an activation fails. */
export interface Notification {
  level: 'error';
  message: string;
  cause: unknown;
}

export type Notify = (notification: Notification) => void;

/**
 * The optional host notifier seeded at the engine root. Browser hosts display
 * action failures in a toast; the engine error channel also records failures.
 */
export const NotificationsContext = createContextKey<Notify>('Notifications');

export function seedNotifications(rootContext: Context, notify: Notify): void {
  rootContext.set(NotificationsContext, of(notify));
}

/** The seeded notifier, or `undefined` when the host seeded none. */
export function useNotify(): Notify | undefined {
  return useAsyncValue(useOptionalContext(NotificationsContext));
}
