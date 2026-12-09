import { createContext } from 'react';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';

/** Authenticated route bootstrap; separate from the telemetry/workers HTML bootstrap. */
export const AuthBootstrapContext = createContext<AuthContextResponse | null>(null);
