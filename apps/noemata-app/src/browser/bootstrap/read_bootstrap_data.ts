import type { BootstrapData } from '@noemata/noemata-api/bootstrap/bootstrap_data.ts';
import { BOOTSTRAP_DATA_KEY } from '@noemata/noemata-api/bootstrap/bootstrap_data.ts';

/**
 * Read bootstrap data that was injected by the server into the HTML shell.
 * Returns an empty object if no bootstrap data was found (e.g. during tests
 * or when running without the server).
 */
export function readBootstrapData(): BootstrapData {
  const value = (globalThis as Record<string, unknown>)[BOOTSTRAP_DATA_KEY];
  if (value && typeof value === 'object') {
    return value as BootstrapData;
  }
  return {};
}
