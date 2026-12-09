import { createContext } from 'react';
import type { CommandContextValue } from './command_types.ts';

/** @internal Holds the command context value provided by `CommandProvider`. */
export const CommandContext = createContext<CommandContextValue | null>(null);
