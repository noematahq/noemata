import { describe, expect, it } from 'vitest';
import { createConverter } from './convert_file_ops.ts';
import { isSharedPath } from './shared_path.ts';

describe('isSharedPath', () => {
  it('classifies paths by the `.shared` convention', () => {
    const paths = [
      'oncall.shared.md',
      'a/b/notes.shared.json',
      'chat.shared',
      '.shared/workflows/runs/r1/meta.json',
      'a/.shared/chat/room.md',
      '.shared.notes/x.md',
      'rooms.shared/incident-42.md',
      // not shared — the `.shared` token must be a complete dotted segment
      'foo.json',
      'sharedspace.md',
      'a/shared/b.json',
      'data.sharedish.json',
    ];

    expect(Object.fromEntries(paths.map((path) => [path, isSharedPath(path)]))).toEqual({
      'oncall.shared.md': true,
      'a/b/notes.shared.json': true,
      'chat.shared': true,
      '.shared/workflows/runs/r1/meta.json': true,
      'a/.shared/chat/room.md': true,
      '.shared.notes/x.md': true,
      'rooms.shared/incident-42.md': true,
      'foo.json': false,
      'sharedspace.md': false,
      'a/shared/b.json': false,
      'data.sharedish.json': false,
    });
  });
});

describe('converter routing for `.shared` paths', () => {
  const STATE_PATH = '.shared/workflows/checks.workflows.json/errors/data/seed.json';
  const CONDITION = { always: {} } as const;

  it('pins writes, deletes, and reads to the shared namespace', () => {
    const converter = createConverter();

    const write = converter.options.write({
      path: STATE_PATH,
      contents: { string: 'hi' },
      condition: CONDITION,
      hash: 'h',
    });
    expect(write.namespace).toBe('shared');

    const del = converter.options.delete({ path: STATE_PATH, condition: CONDITION });
    expect(del.namespace).toBe('shared');

    const read = converter.options.read({ path: STATE_PATH });
    expect(read.namespace).toBe('shared');
    expect(read.version).toBe('0');
  });

  it('routes default paths through the working layer with the repository overlay', () => {
    const converter = createConverter();

    const write = converter.options.write({
      path: 'frames/services.frame.json',
      contents: { string: '{}' },
      condition: CONDITION,
      hash: 'h',
    });
    expect(write.namespace).toBe('shared');

    const read = converter.options.read({ path: 'frames/services.frame.json' });
    expect(read.namespace).toEqual(['shared', 'repository']);
    expect(read.version).toBe('0');
  });

  it('spans shared and repository for pattern-scoped ops', () => {
    const converter = createConverter();
    const find = converter.options.find({ patterns: ['**/*.md'] });
    expect(find.namespace).toEqual(['shared', 'repository']);
  });
});
