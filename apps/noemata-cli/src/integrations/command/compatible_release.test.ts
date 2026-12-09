import { describe, expect, it } from 'vitest';
import { getCliVersion } from '../../version.ts';
import { getSDKVersion } from '../sdk_version.ts';
import { chooseRelease } from './compatible_release.ts';

const PACKAGE = '@acme/noemata-demo';
const SDK = '@noemata/integration-sdk';

describe('chooseRelease', () => {
  const current = `>=${getCliVersion()}`;

  it('chooses the newest release whose compatibility range admits this Noemata', () => {
    expect(
      chooseRelease(PACKAGE, [
        { version: '1.2.0', 'noemata.compatibility': current },
        { version: '1.10.0', 'noemata.compatibility': current },
        { version: '2.0.0', 'noemata.compatibility': '>=99.0.0' },
      ]),
    ).toEqual({ compatible: { version: '1.10.0' } });
  });

  it('skips a release whose SDK peer range excludes the SDK this Noemata carries', () => {
    expect(
      chooseRelease(PACKAGE, [
        { version: '1.0.0', 'noemata.compatibility': current },
        {
          version: '1.1.0',
          'noemata.compatibility': current,
          peerDependencies: { [SDK]: '>=99.0.0' },
        },
      ]),
    ).toEqual({ compatible: { version: '1.0.0' } });
  });

  it('reports the newest release when none admits this Noemata', () => {
    expect(
      chooseRelease(PACKAGE, [
        { version: '2.0.0', 'noemata.compatibility': '>=99.0.0' },
        {
          version: '3.0.0',
          'noemata.compatibility': '>=99.0.0',
          peerDependencies: { [SDK]: '>=99.0.0' },
        },
      ]),
    ).toEqual({
      incompatible: {
        newest: '3.0.0',
        problem: `${PACKAGE}@3.0.0 supports Noemata >=99.0.0, and this is Noemata ${getCliVersion()}; ${PACKAGE}@3.0.0 needs ${SDK} >=99.0.0, and this Noemata carries ${getSDKVersion()}`,
      },
    });
  });

  it('leaves the choice to the package manager when no release declares a range', () => {
    expect(chooseRelease(PACKAGE, [{ version: '1.0.0' }])).toEqual({ unknown: {} });
    expect(chooseRelease(PACKAGE, [])).toEqual({ unknown: {} });
  });
});
