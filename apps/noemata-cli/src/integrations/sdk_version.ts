import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PUBLISHED_SDK_VERSION } from '../published_bundle.ts';

/**
 * The `@noemata/integration-sdk` version this CLI carries: embedded in the
 * published bundle, read from the workspace package from source. A package's
 * SDK peer range must include it.
 */
export function getSDKVersion(): string {
  if (PUBLISHED_SDK_VERSION !== null) {
    return PUBLISHED_SDK_VERSION;
  }
  const manifest = fileURLToPath(import.meta.resolve('@noemata/integration-sdk/package.json'));
  const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version: string };
  return version;
}
