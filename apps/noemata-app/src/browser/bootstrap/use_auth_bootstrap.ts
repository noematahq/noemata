import { useContext } from 'react';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import { AuthBootstrapContext } from './auth_bootstrap_context.ts';

/** Returns the authenticated startup response supplied by the current route. */
export function useAuthBootstrap(): AuthContextResponse {
  const bootstrap = useContext(AuthBootstrapContext);
  if (!bootstrap) {
    throw new Error('useAuthBootstrap must be used within AuthBootstrapContext');
  }
  return bootstrap;
}
