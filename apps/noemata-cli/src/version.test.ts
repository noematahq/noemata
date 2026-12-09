import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getCliVersion } from './version.ts';

describe('getCliVersion', () => {
  it('returns the version declared in the CLI package.json (source mode)', () => {
    // The test runs from source, where `__NOEMATA_CLI_VERSION__` is undefined, so
    // `getCliVersion` reads the manifest one directory up — the same path here.
    const manifestPath = fileURLToPath(new URL('../package.json', import.meta.url));
    const { version } = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version: string };

    expect(getCliVersion()).toBe(version);
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
