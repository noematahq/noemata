import { execFileSync } from 'node:child_process';
import { PUBLISHED_BUILD_ID } from './published_bundle.ts';

let cached: string | undefined | null = null;

/**
 * The build identifier: the git commit SHA.
 *
 * - **Published bundle**: embedded at build time by `build_cli.ts`.
 * - **Source (monorepo)**: resolved from `git rev-parse HEAD` at first call
 *   and cached for the process lifetime.
 *
 * Returns `undefined` when running from source outside a git repository.
 */
export function getBuildId(): string | undefined {
  if (PUBLISHED_BUILD_ID !== null) {
    return PUBLISHED_BUILD_ID;
  }
  if (cached !== null) {
    return cached;
  }
  try {
    cached = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    cached = undefined;
  }
  return cached;
}
