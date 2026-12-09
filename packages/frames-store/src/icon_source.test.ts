import { describe, expect, it } from 'vitest';
import { iconFilePaths, isIconSource, mapIconFiles } from './icon_source.ts';

describe('isIconSource', () => {
  it('accepts a name, one file, or one file per color mode', () => {
    const values = [
      'database',
      { file: 'icon.svg' },
      { file: { light: 'light.svg', dark: 'dark.svg' } },
      { file: { light: 'light.svg' } },
      { name: 'database' },
      1,
    ];
    expect(values.map(isIconSource)).toEqual([true, true, true, false, false, false]);
  });
});

describe('mapIconFiles and iconFilePaths', () => {
  it('maps and lists every file an icon names', () => {
    const icons = ['database', { file: 'a.svg' }, { file: { light: 'l.svg', dark: 'd.svg' } }];
    expect(
      icons.map((icon) => {
        const mapped = mapIconFiles(icon, (path) => `@frames/x/${path}`);
        return { mapped, paths: iconFilePaths(mapped) };
      }),
    ).toEqual([
      { mapped: 'database', paths: [] },
      { mapped: { file: '@frames/x/a.svg' }, paths: ['@frames/x/a.svg'] },
      {
        mapped: { file: { light: '@frames/x/l.svg', dark: '@frames/x/d.svg' } },
        paths: ['@frames/x/l.svg', '@frames/x/d.svg'],
      },
    ]);
  });
});
