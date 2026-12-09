import { describe, expect, it } from 'vitest';
import { isLocalPath } from './local_path.ts';

describe('isLocalPath', () => {
  it('classifies a path by the directories above the file', () => {
    const paths = [
      // a `.local` directory: the whole subtree is local
      '.local/scratch.json',
      'a/b/.local/draft.json',
      // a directory whose name ends in `.local`
      'metrics.local/data.json',
      'a/cache.local/nested/x.json',
      // a file name carries no locality
      'preferences.local.json',
      'frames/dashboard.frame.local.json',
      'frames/mine.local.frame.json',
      'notes.local',
      'a/notes.local',
      // the token must end the directory name
      '.local.foo/baz',
      'a/local/b.json',
      'data.localized/x.json',
      'foo.json',
      'config/server/server.overrides.yml',
    ];

    expect(Object.fromEntries(paths.map((path) => [path, isLocalPath(path)]))).toEqual({
      '.local/scratch.json': true,
      'a/b/.local/draft.json': true,
      'metrics.local/data.json': true,
      'a/cache.local/nested/x.json': true,
      'preferences.local.json': false,
      'frames/dashboard.frame.local.json': false,
      'frames/mine.local.frame.json': false,
      'notes.local': false,
      'a/notes.local': false,
      '.local.foo/baz': false,
      'a/local/b.json': false,
      'data.localized/x.json': false,
      'foo.json': false,
      'config/server/server.overrides.yml': false,
    });
  });
});
