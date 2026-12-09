import { useContext } from 'react';
import { CommandContext } from './command_context.ts';
import type { CommandContextValue } from './command_types.ts';

/**
 * Returns the nearest `CommandProvider`'s context value.
 *
 * Named `use_command_context` so the storybook mock plugin automatically
 * swaps it for `__mocks__/use_command_context.ts` in stories.
 */
export function useCommandContext(): CommandContextValue {
  const ctx = useContext(CommandContext);
  if (!ctx) {
    throw new Error('useCommandContext must be used within a CommandProvider');
  }
  return ctx;
}
