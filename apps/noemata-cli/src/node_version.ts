import semver from 'semver';

/** The supported Node.js range, kept in sync with `package.json` by a test. */
export const SUPPORTED_NODE_RANGE = '>=24.15.0';

/** Returns a compatibility warning when `version` is outside the supported range. */
export function unsupportedNodeWarning(version: string): string | null {
  if (semver.satisfies(version, SUPPORTED_NODE_RANGE)) {
    return null;
  }
  return `Noemata supports Node.js ${SUPPORTED_NODE_RANGE.replace('>=', '')} or newer, and this is Node.js ${version}. Some commands may fail or print warnings.`;
}
