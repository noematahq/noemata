import { describe, expect, it } from 'vitest';
import { changelogSection } from './changelog_section.mts';

const changelog = `# noemata

## 0.2.1

### Patch Changes

- abc1234: The server accepts connections on every loopback address.

## 0.2.0

### Minor Changes

- 70988b0: First release.
`;

describe('changelogSection', () => {
  it('returns the entries of a version without its heading', () => {
    expect({
      latest: changelogSection(changelog, '0.2.1'),
      first: changelogSection(changelog, '0.2.0'),
      unknown: changelogSection(changelog, '0.2'),
    }).toEqual({
      latest:
        '### Patch Changes\n\n- abc1234: The server accepts connections on every loopback address.',
      first: '### Minor Changes\n\n- 70988b0: First release.',
      unknown: undefined,
    });
  });
});
