import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ALL_FILES } from '../../shared/file_layer/file_layer.ts';
import { SubstitutedDraftLayer } from '../../shared/file_layer/substituted_draft_layer.ts';
import { serializeListing } from '../../shared/file_layer/testing/serialize_listing.ts';
import { FileNotFoundError } from '../../shared/file_system/file_errors.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import { DiskLayer } from './disk_layer.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });
const PAGE = file('pages/index.page.json', 'page');
const ON_DISK = file('.settings.json', '{"retention":"7d"}');
const PENDING = file('.settings.json', '{"retention":"3d"}');
const ADDED = file('pages/added.page.json', 'added');

describe('SubstitutedDraftLayer', () => {
  let cwd: string;
  let lifetime: AbortController;
  let layer: SubstitutedDraftLayer;

  beforeEach(async () => {
    lifetime = new AbortController();
    cwd = await mkdtemp(join(tmpdir(), 'noemata-substituted-draft-'));
    await mkdir(join(cwd, 'pages'));
    await Promise.all([
      writeFile(join(cwd, PAGE.path), 'page'),
      writeFile(join(cwd, ON_DISK.path), '{"retention":"7d"}'),
    ]);
    const disk = new DiskLayer({
      cwd,
      changes: null,
      ignore: () => false,
      signal: lifetime.signal,
    });
    layer = new SubstitutedDraftLayer(disk, [PENDING, ADDED]);
  });
  afterEach(async () => {
    lifetime.abort();
    await rm(cwd, { force: true, recursive: true });
  });

  it('lists a substituted file in place of the entry on disk, and one the disk does not have, within the scope', async () => {
    const all = await layer.list(ALL_FILES, null, lifetime.signal);
    if (all === 'unchanged') {
      throw new Error('expected a listing');
    }
    expect({
      all: serializeListing(all),
      pages: serializeListing(
        await layer.list({ patterns: ['pages/**'], exclude: [] }, null, lifetime.signal),
      ),
      known: await layer.list(ALL_FILES, all.token, lifetime.signal),
    }).toEqual({
      all: { [PENDING.path]: PENDING.hash, [ADDED.path]: ADDED.hash, [PAGE.path]: PAGE.hash },
      pages: { [ADDED.path]: ADDED.hash, [PAGE.path]: PAGE.hash },
      known: 'unchanged',
    });
  });

  it('reads a substituted file at its hash, refuses the hash of the file on disk, and leaves the disk unchanged', async () => {
    const results = await layer.read(
      [PAGE, PENDING, { path: PENDING.path, hash: null }, ON_DISK],
      lifetime.signal,
    );
    expect({
      results: results.slice(0, 3),
      stale: 'error' in results[3]! && FileNotFoundError.is(results[3].error),
      disk: await readFile(join(cwd, ON_DISK.path), 'utf-8'),
    }).toEqual({
      results: [{ file: PAGE }, { file: PENDING }, { file: PENDING }],
      stale: true,
      disk: '{"retention":"7d"}',
    });
  });
});
