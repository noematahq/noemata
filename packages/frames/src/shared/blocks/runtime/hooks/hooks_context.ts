import type { Hooks } from './hooks.ts';
import { HooksNotActiveError } from './hooks_errors.ts';

let currentHooks: Hooks | null = null;

export function setCurrentHooks(hooks: Hooks | null): void {
  currentHooks = hooks;
}

export function getCurrentHooks(): Hooks {
  if (!currentHooks) {
    throw new HooksNotActiveError();
  }
  return currentHooks.activeScope();
}

export function getCurrentHooksOrNull(): Hooks | null {
  return currentHooks;
}
