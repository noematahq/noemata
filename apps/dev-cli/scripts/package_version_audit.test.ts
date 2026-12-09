import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  detectDrift,
  formatAge,
  formatTable,
  parseVersion,
  resolvePinnedVersion,
  stalenessScore,
  type AuditRow,
  type DeclaredVersion,
} from './package_version_audit.ts';

describe('parseVersion', () => {
  it('strips a caret range prefix', () => {
    expect(parseVersion('^1.2.3')).toMatchObject({ raw: '1.2.3', major: 1, minor: 2, patch: 3 });
  });

  it('strips a tilde range prefix', () => {
    expect(parseVersion('~1.2.3')).toMatchObject({ raw: '1.2.3', major: 1, minor: 2, patch: 3 });
  });

  it('parses an exact pin with no prefix', () => {
    expect(parseVersion('19.2.3')).toMatchObject({
      major: 19,
      minor: 2,
      patch: 3,
      prerelease: null,
    });
  });

  it('parses a prerelease suffix', () => {
    expect(parseVersion('1.0.0-beta.1')).toMatchObject({
      major: 1,
      minor: 0,
      patch: 0,
      prerelease: 'beta.1',
    });
  });

  it('returns null for a non-semver string', () => {
    expect(parseVersion('latest')).toBeNull();
  });
});

describe('compareVersions', () => {
  const v = (s: string) => {
    const parsed = parseVersion(s);
    if (!parsed) {
      throw new Error(`unparseable test version: ${s}`);
    }
    return parsed;
  };

  it('orders by major, then minor, then patch', () => {
    expect(compareVersions(v('2.0.0'), v('1.9.9'))).toBeGreaterThan(0);
    expect(compareVersions(v('1.2.0'), v('1.1.9'))).toBeGreaterThan(0);
    expect(compareVersions(v('1.1.2'), v('1.1.1'))).toBeGreaterThan(0);
  });

  it('treats equal versions as equal', () => {
    expect(compareVersions(v('1.2.3'), v('1.2.3'))).toBe(0);
  });

  it('orders a prerelease before its release', () => {
    expect(compareVersions(v('1.0.0-beta.1'), v('1.0.0'))).toBeLessThan(0);
  });
});

describe('resolvePinnedVersion', () => {
  it('prefers the catalog pin over literal pins', () => {
    const declared = new Map<string, DeclaredVersion[]>([
      ['react', [{ source: 'apps/foo/package.json (dependencies)', version: '18.0.0' }]],
    ]);
    expect(resolvePinnedVersion('react', { react: '^19.0.0' }, declared)).toBe('^19.0.0');
  });

  it('falls back to the most common literal pin when not in the catalog', () => {
    const declared = new Map<string, DeclaredVersion[]>([
      [
        'lodash',
        [
          { source: 'a/package.json (dependencies)', version: '4.17.21' },
          { source: 'b/package.json (dependencies)', version: '4.17.21' },
          { source: 'c/package.json (dependencies)', version: '4.17.20' },
        ],
      ],
    ]);
    expect(resolvePinnedVersion('lodash', {}, declared)).toBe('4.17.21');
  });

  it('returns null for an unknown package', () => {
    expect(resolvePinnedVersion('unknown-pkg', {}, new Map())).toBeNull();
  });
});

describe('detectDrift', () => {
  it('flags a package pinned to different literal versions across files', () => {
    const declared = new Map<string, DeclaredVersion[]>([
      [
        'lodash',
        [
          { source: 'a/package.json (dependencies)', version: '4.17.21' },
          { source: 'b/package.json (dependencies)', version: '4.17.20' },
        ],
      ],
    ]);
    const issues = detectDrift({}, declared);
    expect(issues).toHaveLength(1);
    expect(issues[0].name).toBe('lodash');
    expect(issues[0].pins.map((pin) => pin.version).sort()).toEqual(['4.17.20', '4.17.21']);
  });

  it('flags a literal pin that disagrees with the catalog', () => {
    const declared = new Map<string, DeclaredVersion[]>([
      ['react', [{ source: 'apps/foo/package.json (dependencies)', version: '18.0.0' }]],
    ]);
    const issues = detectDrift({ react: '^19.0.0' }, declared);
    expect(issues).toHaveLength(1);
    expect(issues[0].pins).toHaveLength(2);
  });

  it('reports nothing when every pin agrees', () => {
    const declared = new Map<string, DeclaredVersion[]>([
      ['react', [{ source: 'apps/foo/package.json (dependencies)', version: '^19.0.0' }]],
    ]);
    expect(detectDrift({ react: '^19.0.0' }, declared)).toEqual([]);
  });
});

describe('stalenessScore', () => {
  const row = (partial: Partial<AuditRow>): AuditRow => ({
    name: 'pkg',
    pinned: '1.0.0',
    latest: '1.0.0',
    majorsBehind: 0,
    minorsBehind: 0,
    releasesBehind: 0,
    pinnedAgeDays: null,
    latestAgeDays: null,
    error: null,
    ...partial,
  });

  it('weighs a major bump above a minor bump above a patch/release count', () => {
    const oneMajor = stalenessScore(row({ majorsBehind: 1 }));
    const manyMinors = stalenessScore(row({ minorsBehind: 999 }));
    const manyReleases = stalenessScore(row({ releasesBehind: 999 }));
    expect(oneMajor).toBeGreaterThan(manyMinors);
    expect(manyMinors).toBeGreaterThan(manyReleases);
  });

  it('is zero for an up-to-date package', () => {
    expect(stalenessScore(row({}))).toBe(0);
  });
});

describe('formatAge', () => {
  it('handles the unknown, today, day, month, and year bands', () => {
    expect(formatAge(null)).toBe('?');
    expect(formatAge(0)).toBe('today');
    expect(formatAge(10)).toBe('10d');
    expect(formatAge(90)).toBe('3mo');
    expect(formatAge(800)).toBe('2.2y');
  });
});

describe('formatTable', () => {
  it('pads columns to the widest cell and adds a separator row', () => {
    const lines = formatTable(['NAME', 'VERSION'], [['react', '19.2.3']]);
    expect(lines).toEqual(['NAME   VERSION', '-----  -------', 'react  19.2.3 ']);
  });
});
