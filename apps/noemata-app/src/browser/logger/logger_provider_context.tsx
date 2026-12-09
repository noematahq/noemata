import { createContext } from 'react';
import type { Logger } from '@noemata/telemetry/logger';

export const LoggerContext = createContext<Logger | undefined>(undefined);
