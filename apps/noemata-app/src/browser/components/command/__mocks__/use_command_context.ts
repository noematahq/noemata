import type { CommandContextValue } from '../command_types.ts';

/**
 * Storybook mock for `useCommandContext`.
 *
 * Returns a static, no-op implementation suitable for rendering components
 * that depend on the command context outside of a real `CommandProvider`.
 */
export function useCommandContext(): CommandContextValue {
  return {
    registerCommand: () => () => {},
    registerSearchProvider: () => () => {},
    execute: () => {},
    open: () => {},
    close: () => {},
    isOpen: false,
  };
}
