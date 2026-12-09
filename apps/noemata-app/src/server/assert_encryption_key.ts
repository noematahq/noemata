import { PLACEHOLDER_ENCRYPTION_KEY } from '@noemata/app-config/defaults.ts';
import { PlaceholderEncryptionKeyError } from './encryption_key_errors.ts';

/**
 * Fail fast at boot when a production server would run on the placeholder DEK.
 *
 * Development is exempt: `pnpm dev` serves a loopback UI from source with no
 * deployment to protect, and demanding a key there would break first run before
 * `noemata init` has written one.
 *
 * @param dev whether this is the development entry point (`serve`'s `dev`).
 */
export function assertUsableEncryptionKey({ key, dev }: { key: string; dev: boolean }): void {
  if (dev) {
    return;
  }
  if (key === PLACEHOLDER_ENCRYPTION_KEY) {
    throw new PlaceholderEncryptionKeyError();
  }
}
