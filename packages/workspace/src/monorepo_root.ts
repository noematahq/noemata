import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Package name used to identify the monorepo root. `pnpm-workspace.yaml` is not
 * unique to the monorepo because pnpm also writes it for some consumer projects.
 */
const MONOREPO_PACKAGE_NAME = 'noemata-monorepo';

/** Whether `dir` is the Noemata monorepo root. */
export function isMonorepoRoot(dir: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      name?: unknown;
    };
    return manifest.name === MONOREPO_PACKAGE_NAME;
  } catch {
    return false;
  }
}

/**
 * The nearest ancestor of `start` (inclusive) that is the monorepo root, or
 * `null` when there is none — the code is running from an installed package
 * rather than from the source tree.
 */
export function findMonorepoRoot(start: string): string | null {
  let current = start;
  while (true) {
    if (isMonorepoRoot(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}
