import { createContext } from 'react';
import type { WorkspaceContextValue } from './workspace_types.ts';

export const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);
