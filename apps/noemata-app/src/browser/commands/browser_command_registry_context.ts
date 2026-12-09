import { createContext } from 'react';
import type { BrowserCommandRegistry } from './create_browser_command_registry.ts';

export const BrowserCommandRegistryContext = createContext<BrowserCommandRegistry | null>(null);
