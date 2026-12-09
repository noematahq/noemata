import { describe, expect, it } from 'vitest';
import { selectCheckFiles } from './changed_check_files.mts';

const triggers = ['**/eslint.config.mjs', '**/package.json', '**/.prettierrc'];

function select(changed: string[], deleted: string[] = []) {
  return selectCheckFiles({ changed, triggers, isFile: (file) => !deleted.includes(file) });
}

describe('selectCheckFiles', () => {
  it('lists the changed files that still exist', () => {
    expect({
      changed: select(['packages/a/src/a.ts', 'docs/b.md']),
      deleted: select(
        ['packages/a/src/a.ts', 'packages/a/src/gone.ts'],
        ['packages/a/src/gone.ts'],
      ),
      nothing: select([]),
    }).toEqual({
      changed: { files: ['packages/a/src/a.ts', 'docs/b.md'] },
      deleted: { files: ['packages/a/src/a.ts'] },
      nothing: { files: [] },
    });
  });

  it('covers every file when a file that configures the tools changed', () => {
    expect({
      nested: select(['packages/a/src/a.ts', 'packages/a/eslint.config.mjs']),
      rootDotfile: select(['.prettierrc']),
      deletedTrigger: select(['packages/a/package.json'], ['packages/a/package.json']),
    }).toEqual({
      nested: { all: { reason: 'packages/a/eslint.config.mjs changed' } },
      rootDotfile: { all: { reason: '.prettierrc changed' } },
      deletedTrigger: { all: { reason: 'packages/a/package.json changed' } },
    });
  });

  it('covers every file above 400 changed files', () => {
    const many = Array.from({ length: 401 }, (_, index) => `packages/a/src/file_${index}.ts`);
    expect({
      atLimit: 'files' in select(many.slice(0, 400)),
      aboveLimit: select(many),
    }).toEqual({
      atLimit: true,
      aboveLimit: { all: { reason: '401 files changed' } },
    });
  });
});
