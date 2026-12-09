import { describe, expect, it } from 'vitest';
import { snapshotVersion } from './snapshot_version.mts';

describe('snapshotVersion', () => {
  it.each([
    ['0.2.0', 'main', '0.3.0-canary-abc123'],
    ['0.2.4', 'main', '0.3.0-canary-abc123'],
    ['0.2.4', 'claude/some-feature', '0.3.0-canary-abc123'],
    ['0.2.4', 'HEAD', '0.3.0-canary-abc123'],
    ['0.2.4', 'release/0.2', '0.2.5-canary-abc123'],
    ['1.4.0', 'release/1.4', '1.4.1-canary-abc123'],
    ['1.4.0', 'main', '1.5.0-canary-abc123'],
  ])('%s on %s gives %s', (version, branch, snapshot) => {
    expect(snapshotVersion({ version, branch, tag: 'canary', commit: 'abc123' })).toBe(snapshot);
  });

  it('rejects a version that is already a prerelease', () => {
    expect(() =>
      snapshotVersion({
        version: '0.3.0-canary-abc',
        branch: 'main',
        tag: 'canary',
        commit: 'def',
      }),
    ).toThrow('0.3.0-canary-abc is not a released semver version');
  });
});
