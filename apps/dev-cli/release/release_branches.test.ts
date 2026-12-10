import { describe, expect, it } from 'vitest';
import { compareVersions, latestReleaseBranch } from './release_branches.mts';

describe('latestReleaseBranch', () => {
  it('picks the branch of the latest minor release by number', () => {
    expect({
      latest: latestReleaseBranch(['release/0.9', 'release/0.10', 'release/0.2', 'main', '']),
      none: latestReleaseBranch(['main', 'claude/release-scripts']),
    }).toEqual({ latest: 'release/0.10', none: undefined });
  });
});

describe('compareVersions', () => {
  it('compares versions by their numeric parts', () => {
    expect(
      [
        ['0.2.1', '0.2.0'],
        ['0.2.0', '0.2.0'],
        ['0.9.3', '0.10.0'],
      ].map(([a, b]) => Math.sign(compareVersions(a!, b!))),
    ).toEqual([1, 0, -1]);
  });
});
