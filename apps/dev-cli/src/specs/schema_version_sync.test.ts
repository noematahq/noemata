import { describe, expect, it } from 'vitest';
import {
  breakingBump,
  noemataBump,
  recordSchemaVersionRelease,
  type SchemaVersionFile,
  type SchemaVersionSyncInput,
  syncSchemaVersions,
} from './schema_version_sync.ts';

const file: SchemaVersionFile = {
  schema_version: 4,
  oldest_served_schema_version: 2,
  releases: [{ schema_version: 3, noemata_version: '1.2.0' }],
};

const input = (overrides: Partial<SchemaVersionSyncInput>): SchemaVersionSyncInput => ({
  file,
  base: file,
  hash: 'v4',
  snapshots: new Map([
    [2, 'v2'],
    [3, 'v3'],
    [4, 'v4'],
  ]),
  baseSnapshots: new Map([
    [2, 'v2'],
    [3, 'v3'],
    [4, 'v4'],
  ]),
  changesets: [],
  noemataVersion: '1.2.0',
  ...overrides,
});

const summary = (sync: ReturnType<typeof syncSchemaVersions>) => ({
  write: sync.write,
  remove: sync.remove,
  problems: sync.problems.map((problem) => problem.split('.')[0]),
});

describe('syncSchemaVersions', () => {
  it('writes the snapshot of a raised version and follows later schema changes', () => {
    const raised = { ...file, schema_version: 5 };
    const base = { ...file, releases: [] };
    const minor = { file: raised, base, changesets: ['minor' as const] };
    expect({
      missing: summary(syncSchemaVersions(input({ ...minor, hash: 'v5' }))),
      changed: summary(
        syncSchemaVersions(
          input({ ...minor, hash: 'v5b', snapshots: new Map([...input({}).snapshots, [5, 'v5']]) }),
        ),
      ),
      current: summary(
        syncSchemaVersions(
          input({ ...minor, hash: 'v5', snapshots: new Map([...input({}).snapshots, [5, 'v5']]) }),
        ),
      ),
    }).toEqual({
      missing: { write: 5, remove: [], problems: [] },
      changed: { write: 5, remove: [], problems: [] },
      current: { write: null, remove: [], problems: [] },
    });
  });

  it('rewrites the snapshot of the schema version until a release serves it', () => {
    expect({
      schemas: summary(syncSchemaVersions(input({ hash: 'v4b' }))),
      deleted: summary(
        syncSchemaVersions(
          input({
            snapshots: new Map([
              [2, 'v2'],
              [3, 'v3'],
            ]),
          }),
        ),
      ),
      meaning: summary(syncSchemaVersions(input({ snapshots: new Map([[4, 'v4']]) }))),
    }).toEqual({
      schemas: { write: 4, remove: [], problems: [] },
      deleted: { write: 4, remove: [], problems: [] },
      meaning: { write: null, remove: [], problems: [] },
    });
  });

  it('refuses to change the snapshot of an older or a released version', () => {
    const released = { ...file, releases: [{ schema_version: 4, noemata_version: '1.3.0' }] };
    expect({
      older: summary(
        syncSchemaVersions(
          input({
            snapshots: new Map([
              [2, 'v2'],
              [3, 'v3b'],
              [4, 'v4'],
            ]),
          }),
        ),
      ),
      schemas: summary(syncSchemaVersions(input({ file: released, base: released, hash: 'v4b' }))),
      edited: summary(
        syncSchemaVersions(
          input({
            file: released,
            base: released,
            hash: 'v4b',
            snapshots: new Map([
              [2, 'v2'],
              [3, 'v3'],
              [4, 'v4b'],
            ]),
          }),
        ),
      ),
      missing: summary(
        syncSchemaVersions(
          input({
            file: released,
            base: released,
            snapshots: new Map([[2, 'v2']]),
            baseSnapshots: new Map(),
          }),
        ),
      ),
    }).toEqual({
      older: {
        write: null,
        remove: [],
        problems: [
          'The snapshot of schema version 3 differs from the one at the base ref, which other builds record',
        ],
      },
      schemas: {
        write: null,
        remove: [],
        problems: [
          'The authored-file schemas accept different documents than schema version 4, which noemata 1',
        ],
      },
      edited: {
        write: null,
        remove: [],
        problems: [
          'The snapshot of schema version 4 differs from the one at the base ref, which other builds record',
        ],
      },
      missing: {
        write: null,
        remove: [],
        problems: ['noemata 1'],
      },
    });
  });

  it('refuses to change a snapshot that only the base ref records as released', () => {
    const released = { ...file, releases: [{ schema_version: 4, noemata_version: '1.3.0' }] };
    expect(summary(syncSchemaVersions(input({ base: released, hash: 'v4b' })))).toEqual({
      write: null,
      remove: [],
      problems: [
        'The authored-file schemas accept different documents than schema version 4, which noemata 1',
      ],
    });
  });

  it('removes the snapshots below the oldest served version and requires the changesets of a raise', () => {
    const backward = { ...file, schema_version: 5, oldest_served_schema_version: 5 };
    expect({
      major: summary(
        syncSchemaVersions(input({ file: backward, hash: 'v5', changesets: ['major'] })),
      ),
      patch: summary(
        syncSchemaVersions(input({ file: backward, hash: 'v5', changesets: ['patch'] })),
      ),
      minor: summary(
        syncSchemaVersions(
          input({ file: { ...file, schema_version: 5 }, hash: 'v5', changesets: [] }),
        ),
      ),
      inverted: summary(
        syncSchemaVersions(
          input({ file: { ...file, oldest_served_schema_version: 5 }, changesets: ['major'] }),
        ),
      ),
    }).toEqual({
      major: { write: 5, remove: [2, 3, 4], problems: [] },
      patch: {
        write: null,
        remove: [2, 3, 4],
        problems: ['The oldest served schema version changed from 2 to 5'],
      },
      minor: { write: null, remove: [], problems: ['The schema version changed from 4 to 5'] },
      inverted: {
        write: null,
        remove: [2, 3, 4],
        problems: [
          'The oldest served schema version 5 is above the schema version 4 in packages/cwd/src/shared/deployment/deployment_schema_version',
        ],
      },
    });
  });
});

describe('syncSchemaVersions below 1.0.0', () => {
  it('accepts a minor changeset when the oldest served version rises', () => {
    const backward = { ...file, schema_version: 5, oldest_served_schema_version: 5 };
    const below = { file: backward, hash: 'v5', noemataVersion: '0.2.0' };
    expect({
      minor: summary(syncSchemaVersions(input({ ...below, changesets: ['minor'] }))),
      patch: syncSchemaVersions(input({ ...below, changesets: ['patch'] })).problems,
    }).toEqual({
      minor: { write: 5, remove: [2, 3, 4], problems: [] },
      patch: [
        'The oldest served schema version changed from 2 to 5. Add a changeset with a `minor` bump for `noemata`.',
      ],
    });
  });
});

describe('breakingBump', () => {
  it('is minor below 1.0.0 and major from 1.0.0', () => {
    expect(['0.2.0', '0.10.3-canary-abc', '1.0.0', '10.1.0'].map(breakingBump)).toEqual([
      'minor',
      'minor',
      'major',
      'major',
    ]);
  });
});

describe('noemataBump', () => {
  it('reads the bump for noemata from the frontmatter', () => {
    expect([
      noemataBump("---\n'noemata': minor\n---\n\nText"),
      noemataBump('---\nnoemata: major\n"@noemata/docs": patch\n---\n'),
      noemataBump('---\n"@noemata/docs": patch\n---\n'),
      noemataBump('noemata: major'),
    ]).toEqual(['minor', 'major', null, null]);
  });
});

describe('recordSchemaVersionRelease', () => {
  it('adds a release for the newest schema version once', () => {
    const recorded = recordSchemaVersionRelease(file, '1.3.0');
    expect({
      recorded: recorded.releases,
      again: recordSchemaVersionRelease(recorded, '1.4.0'),
    }).toEqual({
      recorded: [
        { schema_version: 3, noemata_version: '1.2.0' },
        { schema_version: 4, noemata_version: '1.3.0' },
      ],
      again: recorded,
    });
  });
});
