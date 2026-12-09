import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  compatibilityRange,
  type IntegrationRangeManifest,
  nextBreakingVersion,
  readWorkspaceReleaseVersions,
  sdkPeerSourceRange,
  withIntegrationRanges,
  withSDKPeerSourceRange,
} from './integration_ranges.ts';

const VERSIONS = { noemata: '0.6.1', firstServingRelease: '0.4.2' };

describe('compatibilityRange', () => {
  it.each([
    [{ noemata: '0.6.1', firstServingRelease: '0.4.2' }, '>=0.4.2-0 <0.7.0-0'],
    [{ noemata: '0.6.1', firstServingRelease: null }, '>=0.6.1-0 <0.7.0-0'],
    [{ noemata: '2.1.0', firstServingRelease: '1.8.0' }, '>=1.8.0-0 <3.0.0-0'],
    [{ noemata: '0.1.0-canary-abc', firstServingRelease: null }, '>=0.1.0-0 <0.2.0-0'],
  ])('%o gives %s', (versions, range) => {
    expect(compatibilityRange(versions)).toBe(range);
  });

  it('rejects a version that is not semver', () => {
    expect(() => compatibilityRange({ noemata: 'latest', firstServingRelease: null })).toThrow(
      'latest is not a semver version',
    );
  });
});

describe('nextBreakingVersion', () => {
  it.each([
    ['0.6.1', '0.7.0'],
    ['0.2.0-canary-abc', '0.3.0'],
    ['1.0.0', '2.0.0'],
    ['2.1.4', '3.0.0'],
  ])('%s gives %s', (version, next) => {
    expect(nextBreakingVersion(version)).toBe(next);
  });
});

describe('readWorkspaceReleaseVersions', () => {
  let repoRoot: string;

  beforeEach(async () => {
    repoRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'integration-ranges-'));
    await fsp.mkdir(path.join(repoRoot, 'apps/noemata-cli'), { recursive: true });
    await fsp.mkdir(path.join(repoRoot, 'packages/cwd/src/shared/deployment'), {
      recursive: true,
    });
    await fsp.writeFile(
      path.join(repoRoot, 'apps/noemata-cli/package.json'),
      JSON.stringify({ version: '0.6.1' }),
    );
  });

  afterEach(async () => {
    await fsp.rm(repoRoot, { recursive: true, force: true });
  });

  async function writeSchemaVersions(
    schemaVersion: number,
    releases: { schema_version: number; noemata_version: string }[],
  ): Promise<void> {
    await fsp.writeFile(
      path.join(repoRoot, 'packages/cwd/src/shared/deployment/deployment_schema_version.json'),
      JSON.stringify({
        schema_version: schemaVersion,
        oldest_served_schema_version: 1,
        releases,
      }),
    );
  }

  it('reads the first release that serves the schema version', async () => {
    await writeSchemaVersions(16, [
      { schema_version: 15, noemata_version: '0.3.0' },
      { schema_version: 16, noemata_version: '0.4.2' },
    ]);
    expect(readWorkspaceReleaseVersions(repoRoot)).toEqual({
      noemata: '0.6.1',
      firstServingRelease: '0.4.2',
    });
  });

  it('reads no release while no release serves the schema version', async () => {
    await writeSchemaVersions(17, [{ schema_version: 16, noemata_version: '0.4.2' }]);
    expect(readWorkspaceReleaseVersions(repoRoot)).toEqual({
      noemata: '0.6.1',
      firstServingRelease: null,
    });
  });
});

describe('withIntegrationRanges', () => {
  it('rewrites the compatibility and SDK peer ranges of a first-party package', () => {
    expect(
      withIntegrationRanges(
        {
          name: '@noemata/integrations',
          noemata: { compatibility: 'workspace:^', integrations: {} },
          peerDependencies: { '@noemata/integration-sdk': '>=0.1.0', other: '^1.0.0' },
        },
        VERSIONS,
      ),
    ).toEqual({
      name: '@noemata/integrations',
      noemata: { compatibility: '>=0.4.2-0 <0.7.0-0', integrations: {} },
      peerDependencies: { '@noemata/integration-sdk': '>=0.4.2-0 <0.7.0-0', other: '^1.0.0' },
    });
  });

  it('leaves a package with its own compatibility range unchanged', () => {
    const manifest = {
      noemata: { compatibility: '>=0.2.0' },
      peerDependencies: { '@noemata/integration-sdk': '^0.2.0' },
    };
    expect(withIntegrationRanges(manifest, VERSIONS)).toBe(manifest);
  });

  it('leaves a package without a noemata manifest unchanged', () => {
    const manifest: IntegrationRangeManifest & { name: string } = { name: 'left-pad' };
    expect(withIntegrationRanges(manifest, VERSIONS)).toBe(manifest);
  });
});

describe('sdkPeerSourceRange', () => {
  it.each([
    ['0.4.2', 'workspace:<1.0.0'],
    ['1.0.0', 'workspace:<2.0.0'],
    ['1.3.0-canary-abc', 'workspace:<2.0.0'],
  ])('%s gives %s', (version, range) => {
    expect(sdkPeerSourceRange(version)).toBe(range);
  });
});

describe('withSDKPeerSourceRange', () => {
  it('replaces the exact range changesets writes after a major SDK release', () => {
    expect(
      withSDKPeerSourceRange(
        {
          noemata: { compatibility: 'workspace:^' },
          peerDependencies: { '@noemata/integration-sdk': 'workspace:1.0.0' },
        },
        '1.0.0',
      ),
    ).toEqual({
      noemata: { compatibility: 'workspace:^' },
      peerDependencies: { '@noemata/integration-sdk': 'workspace:<2.0.0' },
    });
  });

  it('leaves a package that is not a first-party integration package unchanged', () => {
    const manifest = { peerDependencies: { '@noemata/integration-sdk': 'workspace:^' } };
    expect(withSDKPeerSourceRange(manifest, '1.0.0')).toBe(manifest);
  });

  it('leaves a first-party package without an SDK peer unchanged', () => {
    const manifest = { noemata: { compatibility: 'workspace:^' } };
    expect(withSDKPeerSourceRange(manifest, '1.0.0')).toBe(manifest);
  });
});
