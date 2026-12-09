import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Absolute path to the package's `content/` tree — the root of the `noemata`
 * frame pack, whose `docs/` subdirectory holds the authoring guides as plain
 * `.md` files.
 *
 * Resolved from this module's own location, so it is correct when `@noemata/docs`
 * is consumed as workspace source (e.g. by the CLI under type-stripping). Callers
 * that run from a bundle where this module's source has been inlined must detect
 * their own copied asset tree first and only fall back to this path — mirroring
 * the `INTEGRATIONS_DIR` pattern in the CLI.
 */
export const docsContentDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../content',
);
