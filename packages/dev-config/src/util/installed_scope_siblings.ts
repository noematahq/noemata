import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface InstalledManifest {
  version: string;
  dependencies?: Record<string, string>;
}

/**
 * The packages in the npm scope of `packageName` that it depends on, directly
 * or through each other, with the versions installed for it. `fromDir` is a
 * package directory whose `node_modules` holds `packageName`.
 */
export function installedScopeSiblings(
  packageName: string,
  fromDir: string,
): Record<string, string> {
  const scope = `${packageName.slice(0, packageName.indexOf('/'))}/`;
  const versions = new Map<string, string>();
  const pending = [realpathSync(join(fromDir, 'node_modules', packageName))];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    const manifest = JSON.parse(
      readFileSync(join(dir, 'package.json'), 'utf8'),
    ) as InstalledManifest;
    // A scoped package lives at `node_modules/<scope>/<name>`, beside its dependencies.
    const nodeModules = dirname(dirname(dir));
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (!name.startsWith(scope) || name === packageName || versions.has(name)) {
        continue;
      }
      const siblingDir = realpathSync(join(nodeModules, name));
      const sibling = JSON.parse(
        readFileSync(join(siblingDir, 'package.json'), 'utf8'),
      ) as InstalledManifest;
      versions.set(name, sibling.version);
      pending.push(siblingDir);
    }
  }
  return Object.fromEntries([...versions].sort(([a], [b]) => a.localeCompare(b)));
}
