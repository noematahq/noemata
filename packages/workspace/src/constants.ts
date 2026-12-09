import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findMonorepoRoot } from './monorepo_root.ts';

/**
 * Environment variable that, when set, pins {@link ROOT_DIR} to a specific
 * absolute path instead of walking up from this file. Useful for tests or
 * deployments where the monorepo isn't present at runtime.
 */
export const NOEMATA_ROOT_DIR_ENV = 'NOEMATA_ROOT_DIR';

/**
 * Absolute root path, resolved from the `NOEMATA_ROOT_DIR` override, the
 * nearest monorepo root, or the current working directory, in that order.
 */
export const ROOT_DIR: string =
  process.env[NOEMATA_ROOT_DIR_ENV] ??
  findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url))) ??
  process.cwd();
