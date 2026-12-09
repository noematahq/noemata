import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseIntegrationPackage } from '@noemata/integration-sdk';

const PACKAGES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** `packages/integrations/`, the package holding every integration the CLI ships. */
export const INTEGRATIONS_DIR = path.join(PACKAGES_DIR, 'integrations');

/**
 * The integration packages in this repository: the shipped one and every
 * `packages/integration-*` package whose `package.json` carries a manifest
 * (the SDK and this package match the name and carry none).
 */
function integrationPackageDirs(): string[] {
  return readdirSync(PACKAGES_DIR, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        (entry.name === 'integrations' || entry.name.startsWith('integration-')),
    )
    .map((entry) => path.join(PACKAGES_DIR, entry.name))
    .filter((dir) => {
      const packageJson = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
        noemata?: unknown;
      };
      return packageJson.noemata !== undefined;
    });
}

/**
 * Every frame pack directory, keyed by the integration's id in its package's
 * manifest: the key under `integrations`, or the `id` of a package that provides
 * one integration. The core pack's `@core`
 * directory is listed as `core`; the CLI installs it in every project.
 */
export function listPackFrameDirs(): Record<string, string> {
  const dirs: Record<string, string> = { core: path.join(INTEGRATIONS_DIR, 'core', '@core') };
  for (const packageDir of integrationPackageDirs()) {
    const pkg = parseIntegrationPackage(
      JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')),
    );
    for (const { id, manifest } of pkg.integrations) {
      if (manifest.frames !== null) {
        dirs[id] = path.join(packageDir, manifest.frames);
      }
    }
  }
  return dirs;
}
