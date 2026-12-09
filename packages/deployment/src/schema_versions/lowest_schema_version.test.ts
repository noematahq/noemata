import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { PUBLISHED_FILES } from '@noemata/cwd/file_layer';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { lowestAcceptingSchemaVersion } from './lowest_schema_version.ts';
import { SCHEMA_VERSION_SNAPSHOTS } from './schema_version_snapshots.ts';

describe('lowestAcceptingSchemaVersion', () => {
  let root: string;
  let lifetime: AbortController;
  const own = { ...SERVED_SCHEMA_VERSIONS };
  /** The newest version with a snapshot, which is the version of the working tree's schemas. */
  const recorded = Math.max(...SCHEMA_VERSION_SNAPSHOTS.keys());

  beforeEach(async () => {
    // This build publishes one version above the recorded schemas and holds their snapshot.
    Object.assign(SERVED_SCHEMA_VERSIONS, { newest: recorded + 1, oldest: recorded });
    lifetime = new AbortController();
    root = await mkdtemp(join(tmpdir(), 'noemata-schema-version-'));
  });
  afterEach(async () => {
    Object.assign(SERVED_SCHEMA_VERSIONS, own);
    lifetime.abort();
    await rm(root, { recursive: true, force: true });
  });

  async function lowest(files: Record<string, string>, from = recorded): Promise<number> {
    await Promise.all(
      Object.entries(files).map(async ([path, contents]) => {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), contents);
      }),
    );
    const directory = new LayeredWorkingDirectory({
      layers: [
        new DiskLayer({ cwd: root, changes: null, ignore: () => false, signal: lifetime.signal }),
      ],
      scope: PUBLISHED_FILES,
      contents: null,
      onRefreshError: () => {},
      signal: lifetime.signal,
    });
    await directory.refresh(lifetime.signal);
    return lowestAcceptingSchemaVersion({ directory, from, signal: lifetime.signal });
  }

  it('records the served version when its schemas accept every authored file', async () => {
    expect(
      await lowest({
        '@frames/a.templates.json': '{ "templates": {} }',
        '@frames/notes.md': '# Not a schema-validated file',
        '@frames/.local/b.templates.json': '{ "not": "published" }',
      }),
    ).toBe(recorded);
  });

  it('records the newest version when a file uses what an older version rejects', async () => {
    expect(
      await lowest({
        '@frames/a.templates.json': '{ "templates": {}, "unknown_field": true }',
      }),
    ).toBe(recorded + 1);
  });

  it('records the newest version for a file that is not valid JSON, and for a served version without a snapshot', async () => {
    const invalid = await lowest({ '@frames/a.templates.json': '{ not json' });
    const unrecorded = await lowest(
      { '@frames/a.templates.json': '{ "templates": {} }' },
      recorded + 1,
    );
    expect({ invalid, unrecorded }).toEqual({ invalid: recorded + 1, unrecorded: recorded + 1 });
  });
});
