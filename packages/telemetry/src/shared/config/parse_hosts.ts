import castArray from 'lodash-es/castArray.js';

/**
 * Normalize the `collector.hosts` config value into a clean list. Accepts the
 * scalar-or-array shape the config allows, trims each entry, and drops empties
 * so a stray `''` or trailing comma doesn't become a bogus endpoint.
 */
export function parseHosts(hosts?: string | string[]): string[] {
  if (!hosts) {
    return [];
  }
  return castArray(hosts)
    .map((host) => host.trim())
    .filter(Boolean);
}
