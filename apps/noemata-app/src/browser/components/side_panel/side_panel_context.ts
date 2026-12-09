import { createContext } from 'react';
import type { SidePanelContextValue } from './side_panel_types.ts';

export const SidePanelContext = createContext<SidePanelContextValue | null>(null);
