import { describe, expect, it } from 'vitest';
import type { DraftPathResolution } from '@noemata/cwd/deployment/draft_update';
import type { FileMutationResult } from '@noemata/cwd/file_layer';
import { StaleContentError } from '@noemata/cwd/file_system';
import { resolveOutcome } from './resolve_outcome.ts';

const conflict = (path: string) => ({ path, draft: `${path}-mine`, revision: `${path}-theirs` });
const conflicts = [conflict('a.md'), conflict('b.md')];
const take = (path: string, side: 'ours' | 'theirs'): DraftPathResolution => ({
  path,
  take: side,
  expected: `${path}-mine`,
});
const success: FileMutationResult = { success: {} };
const stale: FileMutationResult = {
  error: new StaleContentError('b.md', 'b.md-mine', 'b.md-other'),
};

describe('resolveOutcome', () => {
  it('asks for a publish only when a kept version waits for one', () => {
    expect({
      theirs: resolveOutcome({
        conflicts,
        resolutions: [take('a.md', 'theirs'), take('b.md', 'theirs')],
        results: [success, success],
      }),
      mixed: resolveOutcome({
        conflicts,
        resolutions: [take('a.md', 'ours'), take('b.md', 'theirs')],
        results: [success, success],
      }),
    }).toEqual({
      theirs: "Resolved. Each path now has the deployment's version.",
      mixed: 'Resolved. Run `noemata publish` to publish the versions you kept.',
    });
  });

  it('counts a skipped or failed resolution as a conflict left', () => {
    expect({
      skipped: resolveOutcome({
        conflicts,
        resolutions: [take('a.md', 'ours')],
        results: [success],
      }),
      failed: resolveOutcome({
        conflicts,
        resolutions: [take('a.md', 'theirs'), take('b.md', 'theirs')],
        results: [success, stale],
      }),
      none: resolveOutcome({
        conflicts,
        resolutions: [take('b.md', 'theirs')],
        results: [stale],
      }),
    }).toEqual({
      skipped:
        '1 conflict(s) left unresolved. Run `noemata publish` to publish the versions you kept.',
      failed: '1 conflict(s) left unresolved.',
      none: 'Nothing was resolved.',
    });
  });
});
