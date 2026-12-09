import fsp from 'node:fs/promises';
import path from 'node:path';
import { execa } from 'execa';

export type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm';

const LOCKFILES: ReadonlyArray<[string, PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
];

async function exists(file: string): Promise<boolean> {
  return fsp.access(file).then(
    () => true,
    () => false,
  );
}

/**
 * The package manager whose lockfile the project directory holds, walking up
 * to the nearest one so a project inside a larger repository uses that
 * repository's manager. npm when there is none.
 */
export async function detectPackageManager(projectDir: string): Promise<PackageManager> {
  let dir = path.resolve(projectDir);
  for (;;) {
    for (const [lockfile, manager] of LOCKFILES) {
      if (await exists(path.join(dir, lockfile))) {
        return manager;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return 'npm';
    }
    dir = parent;
  }
}

/** Create a minimal `package.json` in `projectDir` when there is none, so an install has a target. */
export async function ensurePackageJSON(projectDir: string): Promise<boolean> {
  const file = path.join(projectDir, 'package.json');
  if (await exists(file)) {
    return false;
  }
  await fsp.writeFile(file, `${JSON.stringify({ private: true }, null, 2)}\n`);
  return true;
}

/** Run the package manager's install of `spec` in `projectDir`, inheriting its output. */
export async function installPackage(
  manager: PackageManager,
  projectDir: string,
  spec: string,
): Promise<void> {
  const args = manager === 'npm' ? ['install', spec] : ['add', spec];
  await execa(manager, args, { cwd: projectDir, stdio: 'inherit' });
}

/** Run the package manager's removal of `name` in `projectDir`, inheriting its output. */
export async function uninstallPackage(
  manager: PackageManager,
  projectDir: string,
  name: string,
): Promise<void> {
  const args = manager === 'npm' ? ['uninstall', name] : ['remove', name];
  await execa(manager, args, { cwd: projectDir, stdio: 'inherit' });
}
