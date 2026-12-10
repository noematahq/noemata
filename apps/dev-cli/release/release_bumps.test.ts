import { describe, expect, it } from 'vitest';
import {
  releaseProblems,
  releaseTitle,
  unappliedReleases,
  type PackageRelease,
} from './release_bumps.mts';

function release(name: string, type: PackageRelease['type'], newVersion: string): PackageRelease {
  return { name, type, oldVersion: '0.2.0', newVersion };
}

const minor = [
  release('noemata', 'minor', '0.3.0'),
  release('@noemata/integration-sdk', 'minor', '0.3.0'),
  release('@noemata/integrations', 'minor', '0.3.0'),
  release('@noemata/integration-docker', 'patch', '0.2.1'),
  release('@noemata/noemata-app', 'patch', '0.0.2'),
];
const patch = [
  release('noemata', 'patch', '0.2.1'),
  release('@noemata/integrations', 'patch', '0.2.1'),
  release('@noemata/frames', 'none', '0.2.0'),
];

describe('releaseProblems', () => {
  it('accepts a minor release on main and a patch release on a release branch', () => {
    expect({
      minor: releaseProblems('main', minor),
      patch: releaseProblems('release/0.2', patch),
    }).toEqual({ minor: [], patch: [] });
  });

  it('refuses a patch release on main', () => {
    expect(releaseProblems('main', patch)).toEqual([
      '`main` leads to the next minor release of noemata, and the pending changesets give noemata 0.2.1. Prepare a patch release on its `release/<major>.<minor>` branch.',
    ]);
  });

  it('refuses a minor release on a release branch', () => {
    expect(releaseProblems('release/0.2', minor)).toEqual([
      'noemata has a `minor` changeset (0.3.0). `release/0.2` receives patch releases only.',
      '@noemata/integration-sdk has a `minor` changeset (0.3.0). `release/0.2` receives patch releases only.',
      '@noemata/integrations has a `minor` changeset (0.3.0). `release/0.2` receives patch releases only.',
    ]);
  });

  it('refuses a major changeset below 1.0.0', () => {
    expect(
      releaseProblems('main', [...minor, release('@noemata/frames', 'major', '1.0.0')]),
    ).toEqual([
      '@noemata/frames would go from 0.2.0 to 1.0.0. Below 1.0.0, a breaking change is a `minor` changeset.',
    ]);
  });

  it('requires every integration package in a minor release', () => {
    expect(
      releaseProblems(
        'main',
        minor.filter(({ name }) => name !== '@noemata/integration-docker'),
      ),
    ).toEqual([
      '@noemata/integration-docker has no changeset. Each minor release of noemata releases every integration package.',
    ]);
  });

  it('refuses changesets that release no published package', () => {
    expect(releaseProblems('main', [release('@noemata/noemata-app', 'patch', '0.0.2')])).toEqual([
      'No pending changeset releases a published package.',
    ]);
  });
});

describe('releaseTitle', () => {
  it('names the release after noemata, or after every package without it', () => {
    const integrations = [
      { name: '@noemata/integrations', version: '0.2.1' },
      { name: '@noemata/integration-docker', version: '0.2.2' },
    ];
    expect({
      withNoemata: releaseTitle([...integrations, { name: 'noemata', version: '0.2.1' }]),
      without: releaseTitle(integrations),
    }).toEqual({
      withNoemata: 'noemata 0.2.1',
      without: '@noemata/integrations 0.2.1, @noemata/integration-docker 0.2.2',
    });
  });
});

describe('unappliedReleases', () => {
  it('names the releases whose manifest lacks the planned version', () => {
    const manifests: Record<string, string> = {
      noemata: '0.2.1',
      '@noemata/integrations': '0.2.0',
    };
    expect(unappliedReleases(patch.slice(0, 2), (name) => manifests[name]!)).toEqual([
      '@noemata/integrations is at 0.2.0 in its manifest, and the release gives it 0.2.1.',
    ]);
  });
});
