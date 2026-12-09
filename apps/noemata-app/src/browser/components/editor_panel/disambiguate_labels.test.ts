import { describe, expect, it } from 'vitest';
import { disambiguateLabels } from './disambiguate_labels.ts';

describe('disambiguateLabels', () => {
  it('uses basenames when all are unique', () => {
    const result = disambiguateLabels(['src/app.tsx', 'readme.md', 'package.json']);
    expect(Object.fromEntries(result)).toEqual({
      'src/app.tsx': 'app.tsx',
      'readme.md': 'readme.md',
      'package.json': 'package.json',
    });
  });

  it('disambiguates files with the same basename', () => {
    const result = disambiguateLabels([
      'src/utils/index.ts',
      'packages/core/index.ts',
      'readme.md',
    ]);
    expect(Object.fromEntries(result)).toEqual({
      'src/utils/index.ts': 'utils/index.ts',
      'packages/core/index.ts': 'core/index.ts',
      'readme.md': 'readme.md',
    });
  });

  it('adds more segments when parent dirs also collide', () => {
    const result = disambiguateLabels(['a/shared/index.ts', 'b/shared/index.ts']);
    expect(Object.fromEntries(result)).toEqual({
      'a/shared/index.ts': 'a/shared/index.ts',
      'b/shared/index.ts': 'b/shared/index.ts',
    });
  });

  it('disambiguates collisions among real frame paths', () => {
    const result = disambiguateLabels([
      '@frames/services/index.frame.json',
      '@frames/hosts/index.frame.json',
    ]);
    expect(Object.fromEntries(result)).toEqual({
      '@frames/services/index.frame.json': 'services/index.frame.json',
      '@frames/hosts/index.frame.json': 'hosts/index.frame.json',
    });
  });

  it('handles a single file', () => {
    const result = disambiguateLabels(['settings.json']);
    expect(Object.fromEntries(result)).toEqual({
      'settings.json': 'settings.json',
    });
  });

  it('handles empty input', () => {
    const result = disambiguateLabels([]);
    expect(Object.fromEntries(result)).toEqual({});
  });

  it('handles three-way collisions', () => {
    const result = disambiguateLabels(['a/settings.json', 'b/settings.json', 'c/settings.json']);
    expect(Object.fromEntries(result)).toEqual({
      'a/settings.json': 'a/settings.json',
      'b/settings.json': 'b/settings.json',
      'c/settings.json': 'c/settings.json',
    });
  });
});
