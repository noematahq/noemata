import { describe, expect, it } from 'vitest';
import { keepHint, takeHint } from './prompt_resolutions.ts';

describe('the hints of a conflict prompt', () => {
  it('say what each choice does to the file', () => {
    const hints = (draft: string | null, revision: string | null) => {
      const conflict = { path: 'a.md', draft, revision };
      return [keepHint(conflict), takeHint(conflict)];
    };
    expect({
      bothEdited: hints('mine', 'theirs'),
      deletedLocally: hints(null, 'theirs'),
      deletedInDeployment: hints('mine', null),
    }).toEqual({
      bothEdited: ['your version is published', 'overwrites your version'],
      deletedLocally: ['your deletion is published', "restores the deployment's version"],
      deletedInDeployment: ['your version is published', 'deletes your copy'],
    });
  });
});
