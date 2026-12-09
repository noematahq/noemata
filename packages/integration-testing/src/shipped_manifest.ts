import { type PackagedIntegration, readIntegrationPackage } from '@noemata/integration-sdk';
import { INTEGRATIONS_DIR } from './pack_dirs.ts';

/** The manifest entry of the shipped integration `id`, as the CLI reads it. */
export async function readShippedIntegration(id: string): Promise<PackagedIntegration> {
  const pkg = await readIntegrationPackage(INTEGRATIONS_DIR);
  const integration = pkg.integrations.find((entry) => entry.id === id);
  if (!integration) {
    throw new Error(`${pkg.packageName} ships no integration "${id}"`);
  }
  return integration;
}
