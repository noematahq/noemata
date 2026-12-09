import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PUBLISHED_VERSION } from './published_bundle.ts';

/**
 * The CLI's version.
 * - **Published bundle**: embedded at build time (no runtime file read).
 * - **Source (monorepo)**: read from `package.json` one directory up from this
 *   module (`src/` → the package root).
 */
export function getCliVersion(): string {
  if (PUBLISHED_VERSION !== null) {
    return PUBLISHED_VERSION;
  }
  const manifest = fileURLToPath(new URL('../package.json', import.meta.url));
  const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version: string };
  return version;
}
