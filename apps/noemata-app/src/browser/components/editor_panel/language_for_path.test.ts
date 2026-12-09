import { describe, expect, it } from 'vitest';
import { languageForPath } from './language_for_path.ts';

describe('languageForPath', () => {
  it('chooses the editor language from the file extension', () => {
    const paths = [
      '@frames/services/service.frame.json',
      'notes/README.md',
      'queries/errors.SQL',
      '@frames/@acme/icon.svg',
      '@frames/services/service.resources.js',
      'config.yaml',
      'Makefile',
      'dir.json/notes',
    ];
    expect(Object.fromEntries(paths.map((path) => [path, languageForPath(path)]))).toEqual({
      '@frames/services/service.frame.json': 'json',
      'notes/README.md': 'markdown',
      'queries/errors.SQL': 'sql',
      '@frames/@acme/icon.svg': 'xml',
      '@frames/services/service.resources.js': 'plaintext',
      'config.yaml': 'plaintext',
      Makefile: 'plaintext',
      'dir.json/notes': 'plaintext',
    });
  });
});
