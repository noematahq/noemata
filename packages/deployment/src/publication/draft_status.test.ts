import { describe, expect, it } from 'vitest';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import type { DraftUpdatePlan } from '@noemata/cwd/deployment/draft_update';
import { draftStatus } from './draft_status.ts';

describe('draftStatus', () => {
  it('reports draft changes, conflicts, local files, paths to take, and the required version bump', () => {
    const plan: DraftUpdatePlan = {
      revision: {
        id: 'r2',
        parent: 'r1',
        generation: 2,
        schema_version: SERVED_SCHEMA_VERSIONS.newest,
        deployment_name: 'noemata',
        author: { name: 'jane', username: 'jane' },
        message: 'Publish',
        timestamp: '2026-09-24T00:00:00.000Z',
        noemata_version: null,
      },
      take: [
        { path: 'behind.md', draft: 'a', revision: 'b' },
        { path: 'added-elsewhere.md', draft: null, revision: 'c' },
      ],
      adopt: [],
      kept: [
        { path: 'added.md', draft: 'n', revision: null },
        { path: 'deleted.md', draft: null, revision: 'd' },
        { path: 'edited.md', draft: 'e2', revision: 'e1' },
      ],
      keptOlderBases: false,
      conflicts: [{ path: 'both.md', draft: 'x', revision: 'y', kind: 'both-edited' }],
      local: ['notes.local.md'],
    };
    expect(draftStatus(plan, null)).toEqual({
      revision: { id: 'r2', generation: 2 },
      changes: [
        { path: 'added.md', draft: 'n', revision: null, kind: 'added' },
        { path: 'deleted.md', draft: null, revision: 'd', kind: 'deleted' },
        { path: 'edited.md', draft: 'e2', revision: 'e1', kind: 'modified' },
      ],
      conflicts: [{ path: 'both.md', draft: 'x', revision: 'y', kind: 'both-edited' }],
      local: ['notes.local.md'],
      behind: ['added-elsewhere.md', 'behind.md'],
      required_version_bump: null,
    });
    const unreleased = { schemaVersion: 3, noemataVersion: null };
    const released = { schemaVersion: 2, noemataVersion: '1.3.0' };
    expect({
      released: draftStatus(plan, {
        raised: { from: released, to: { schemaVersion: 3, noemataVersion: '1.4.0' } },
      }).required_version_bump,
      raised: draftStatus(plan, {
        raised: { from: released, to: unreleased },
      }).required_version_bump,
      schemas: draftStatus(plan, { schemas: { version: unreleased } }).required_version_bump,
    }).toEqual({
      released: {
        summary: 'Publishing this change will require noemata 1.4.0',
        detail:
          'Previously, noemata 1.3.0 was required. Make sure that all instances have been updated to 1.4.0 before publishing.',
      },
      raised: {
        summary: 'Publishing this change will require an unreleased build (schema version 3)',
        detail:
          'Previously, noemata 1.3.0 was required. Make sure that all instances have been updated to a build with schema version 3 before publishing.',
      },
      schemas: {
        summary: "Publishing this change will require this build's schemas for schema version 3",
        detail:
          'Instances on another build of schema version 3 may reject the published files. Make sure that all instances have been updated to this build before publishing.',
      },
    });
  });
});
