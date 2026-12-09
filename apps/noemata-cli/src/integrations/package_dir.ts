import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SELF_ENTRY } from '../self_entry.ts';

/**
 * Where the published bundle keeps the vendored integrations' package files
 * (`package.json`, `frames/`, `skills/`, `settings.schema.json`), copied by
 * `copyIntegrationAssets` in `build_cli.ts` under each package's name.
 * Anchored to {@link SELF_ENTRY}: the bundle splits into chunks, so a module's
 * own `import.meta.url` can sit one directory too deep.
 */
const BUNDLED_INTEGRATIONS_DIR = path.join(path.dirname(SELF_ENTRY), 'integrations');

/**
 * Absolute root directory of a vendored integration package. In the published
 * bundle that is the copied asset tree; from source it is the workspace
 * package, resolved through its `package.json` export.
 */
export function resolveVendoredPackageDir(packageName: string): string {
  const bundled = path.join(BUNDLED_INTEGRATIONS_DIR, packageName);
  if (existsSync(path.join(bundled, 'package.json'))) {
    return bundled;
  }
  return path.dirname(fileURLToPath(import.meta.resolve(`${packageName}/package.json`)));
}

/**
 * Root directory of a package installed for the project: the first
 * `node_modules/<name>/package.json` found walking up from `projectDir`, the
 * way Node resolves a bare specifier. `null` when no directory on that path
 * holds the package. Linked packages resolve to their source directory.
 */
export function resolveProjectPackageDir(projectDir: string, packageName: string): string | null {
  let dir = path.resolve(projectDir);
  for (;;) {
    const candidate = path.join(dir, 'node_modules', packageName);
    if (existsSync(path.join(candidate, 'package.json'))) {
      // Node cannot strip TypeScript through a node_modules path, including a linked checkout.
      return realpathSync(candidate);
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}
