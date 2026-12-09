import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import {
  FileStoreWorkingDirectory,
  REPO_NAMESPACE,
  SHARED_NAMESPACE,
  VERSION_MUTABLE,
} from '@noemata/cwd/file_store';
import { createAreaLayers } from '@noemata/cwd/file_store/area_layers';
import { DEFAULT_FILE_STORE_AREAS } from '@noemata/cwd/file_store/areas';
import { ALL_FILES } from '@noemata/cwd/file_layer';
import { DeploymentLayer } from '@noemata/cwd/file_layer/deployment';
import { DraftLayer } from '@noemata/cwd/file_layer/draft';
import { PlannedDeploymentLayer } from '@noemata/cwd/file_layer/planned_deployment';
import {
  listStoreWorkingFiles,
  storeWorkingFilesLayer,
} from '@noemata/cwd/file_store/store_working_files';
import { serializeListing } from '@noemata/cwd/file_layer/testing/serialize_listing';
import { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import {
  planPublication,
  publishDraft,
  type PublishDraftOptions,
} from '@noemata/cwd/deployment/publication';
import { FileStoreRevisionTrees } from '@noemata/cwd/deployment/file_store_revision_trees';
import type { DeploymentRevision } from '@noemata/cwd/deployment/revision';
import { withHash, type File } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { createTestClient } from '../../shared/testing/test_client.ts';
import { uniqueTestPrefix } from '../../shared/testing/unique_test_prefix.ts';
import { ClickHouseFileStoreClient } from './create_clickhouse_file_store_client.ts';
import { FILE_STORE_SCHEMA_MARKER_PATH } from './file_store_schema_upgrade.ts';

const file = (path: string, string: string) => withHash({ path, contents: { string } });

let client: ClickHouseClientLike;
let prefix: string;
let directory: string;
let lifetime: AbortController;
let fileStore: ClickHouseFileStoreClient;
let coordinator: LocalCoordinator;

beforeAll(() => {
  client = createTestClient();
});
afterAll(async () => {
  await client.close();
});

beforeEach(async () => {
  lifetime = new AbortController();
  prefix = uniqueTestPrefix('layers_test');
  directory = await mkdtemp(join(tmpdir(), 'noemata-file-layers-'));
  coordinator = new LocalCoordinator({ directory });
  fileStore = new ClickHouseFileStoreClient({
    client,
    prefix,
    username: 'tester',
    encryption: null,
    coordination: coordinator,
    areas: DEFAULT_FILE_STORE_AREAS,
    database: 'default',
  });
  await fileStore.ensureSchema();
});
afterEach(async () => {
  lifetime.abort();
  await Promise.allSettled([
    client.command({ query: `DROP TABLE IF EXISTS ${prefix}_file_versions` }),
    client.command({ query: `DROP TABLE IF EXISTS ${prefix}_file_blobs` }),
    rm(directory, { force: true, recursive: true }),
  ]);
});

describe('DraftLayer', () => {
  it('lists the writes and tombstones of one user and derives the token from the listing', async () => {
    const ben = new DraftLayer({ fileStore, username: 'ben' });
    const jane = new DraftLayer({ fileStore, username: 'jane' });
    const page = file('pages/index.page.json', 'page');
    const notes = file('.local/notes.md', 'notes');
    await ben.apply([{ write: page }, { write: notes }], lifetime.signal);
    await jane.apply([{ delete: { path: page.path } }], lifetime.signal);

    const listing = await ben.list(ALL_FILES, null, lifetime.signal);
    expect(serializeListing(listing)).toEqual({ [notes.path]: notes.hash, [page.path]: page.hash });
    expect(serializeListing(await jane.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [page.path]: 'deleted',
    });
    expect(
      serializeListing(
        await ben.list({ patterns: ['pages/**'], exclude: [] }, null, lifetime.signal),
      ),
    ).toEqual({ [page.path]: page.hash });
    if (listing === 'unchanged') {
      throw new Error('expected a listing');
    }
    expect(await ben.list(ALL_FILES, listing.token, lifetime.signal)).toBe('unchanged');

    await ben.apply([{ delete: { path: notes.path } }], lifetime.signal);
    expect(serializeListing(await ben.list(ALL_FILES, listing.token, lifetime.signal))).toEqual({
      [notes.path]: 'deleted',
      [page.path]: page.hash,
    });
    expect(await ben.read([page], lifetime.signal)).toEqual([{ file: page }]);
  });
});

describe('DeploymentHistory and DeploymentLayer on version rows', () => {
  let history: DeploymentHistory;

  beforeEach(() => {
    history = new DeploymentHistory({
      reads: 'serving',
      deployment: 'noemata',
      layers: createAreaLayers({
        coordinator,
        files: new FileStoreWorkingDirectory({ fileStore }),
        areas: DEFAULT_FILE_STORE_AREAS,
      }),
      trees: new FileStoreRevisionTrees({ fileStore }),
      signal: lifetime.signal,
    });
  });

  async function publish(content: File[]): Promise<DeploymentRevision> {
    const plan = new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content,
      author: { name: 'Jane' },
      message: 'Publish',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    return history.publish(plan, lifetime.signal);
  }

  it('stores one full tree per revision', async () => {
    const page = file('pages/index.page.json', 'one');
    const query = file('queries/errors.sql', 'SELECT 1');
    const first = await publish([page, query]);
    const edited = file(page.path, 'two');
    const second = await publish([edited, query]);

    const latest = new DeploymentLayer({ history, revision: 'latest' });
    const pinned = new DeploymentLayer({ history, revision: { pinned: { id: first.id } } });
    const listing = await latest.list(ALL_FILES, first.id, lifetime.signal);
    expect(serializeListing(listing)).toEqual({
      [page.path]: edited.hash,
      [query.path]: query.hash,
    });
    expect(listing).toMatchObject({ token: second.id });
    expect(await latest.list(ALL_FILES, second.id, lifetime.signal)).toBe('unchanged');
    expect(serializeListing(await pinned.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [page.path]: page.hash,
      [query.path]: query.hash,
    });
    expect(await pinned.read([page, query], lifetime.signal)).toEqual([
      { file: page },
      { file: query },
    ]);
    expect(await latest.read([edited], lifetime.signal)).toEqual([{ file: edited }]);
  });

  it('adopts the working files of the store as generation 0 without storing their contents again', async () => {
    const files = new FileStoreWorkingDirectory({ fileStore });
    const page = file('pages/index.page.json', 'one');
    const gone = file('pages/gone.page.json', 'gone');
    await files.write({ ...page, condition: { always: {} } }, lifetime.signal);
    await files.write({ ...gone, condition: { always: {} } }, lifetime.signal);
    await files.delete({ path: gone.path, condition: { always: {} } }, lifetime.signal);
    // Area files, such as the marker the schema upgrade writes, and local files are not adopted.
    await files.write(
      { ...file(FILE_STORE_SCHEMA_MARKER_PATH, '{}'), condition: { always: {} } },
      lifetime.signal,
    );
    await files.write(
      { ...file('.local/notes.md', 'mine'), condition: { always: {} } },
      lifetime.signal,
    );

    const adopted = await listStoreWorkingFiles(fileStore, lifetime.signal);
    expect(adopted).toEqual({
      published: [{ path: page.path, hash: page.hash }],
      local: ['.local/notes.md'],
    });
    const plan = new DeploymentPlan({
      base: await history.snapshot(lifetime.signal),
      content: adopted.published,
      author: { name: 'operator' },
      message: 'Initial revision',
      noemataVersion: '0.0.0-test',
      schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
    });
    expect(plan.changed()).toEqual([]);
    // The planned layer reads adopted files before generation 0 is published.
    const planned = new PlannedDeploymentLayer(plan, storeWorkingFilesLayer(fileStore));
    expect(await planned.read([page], lifetime.signal)).toEqual([{ file: page }]);
    const revision = await history.publish(plan, lifetime.signal);
    expect(revision).toMatchObject({ generation: 0, parent: null });

    const layer = new DeploymentLayer({ history, revision: 'latest' });
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [page.path]: page.hash,
    });
    expect(await layer.read([page], lifetime.signal)).toEqual([{ file: page }]);
  });

  it('lists working files across namespaces and reads them by hash', async () => {
    const shared = file('pages/shared.page.json', 'shared');
    const repository = file('pages/repository.page.json', 'repository');
    const mutable = { condition: { always: {} }, version: VERSION_MUTABLE } as const;
    await Promise.all([
      fileStore.write({ ...shared, ...mutable, namespace: SHARED_NAMESPACE }, lifetime.signal),
      fileStore.write({ ...repository, ...mutable, namespace: REPO_NAMESPACE }, lifetime.signal),
      fileStore.write(
        { ...file('notes.local/mine.md', 'mine'), ...mutable, namespace: '~ben' },
        lifetime.signal,
      ),
    ]);

    const adopted = await listStoreWorkingFiles(fileStore, lifetime.signal);
    expect({
      ...adopted,
      published: [...adopted.published].sort((a, b) => a.path.localeCompare(b.path)),
    }).toEqual({
      published: [
        { path: repository.path, hash: repository.hash },
        { path: shared.path, hash: shared.hash },
      ],
      local: ['notes.local/mine.md'],
    });
    const unknown = file('pages/unknown.page.json', 'unknown');
    const read = await storeWorkingFilesLayer(fileStore).read(
      [shared, unknown, repository],
      lifetime.signal,
    );
    expect(read.map((result) => ('file' in result ? result.file : result.error.name))).toEqual([
      shared,
      'FileNotFoundError',
      repository,
    ]);
  });

  it('publishes a draft over the deployment without storing the draft rows in the revision', async () => {
    const page = file('pages/index.page.json', 'one');
    await publish([page]);
    const draft = new DraftLayer({ fileStore, username: 'ben' });
    const edited = file(page.path, 'draft');
    await draft.apply([{ write: edited }], lifetime.signal);
    const layer = new DeploymentLayer({ history, revision: 'latest' });
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [page.path]: page.hash,
    });
    await publish([edited]);
    expect(serializeListing(await layer.list(ALL_FILES, null, lifetime.signal))).toEqual({
      [page.path]: edited.hash,
    });
  });

  describe('publishing a draft in the store', () => {
    const page = file('pages/index.page.json', 'one');
    const query = file('queries/errors.sql', 'SELECT 1');
    let draft: DraftLayer;
    let directory: LayeredWorkingDirectory;

    beforeEach(async () => {
      await publish([page, query]);
      draft = new DraftLayer({ fileStore, username: 'jane' });
      directory = new LayeredWorkingDirectory({
        layers: [draft, new DeploymentLayer({ history, revision: 'latest' })],
        scope: ALL_FILES,
        contents: null,
        onRefreshError: (error) => {
          throw error;
        },
        signal: lifetime.signal,
      });
    });

    function options(): PublishDraftOptions {
      return {
        draft,
        history,
        author: { name: 'jane', username: 'jane' },
        message: 'Publish',
        noemataVersion: '0.0.0-test',
        rewrite: null,
        schema: async () => ({ schema_version: SERVED_SCHEMA_VERSIONS.newest }),
        dryRun: false,
        bumpRequiredVersion: false,
        validate: null,
        install: null,
        contents: null,
        signal: lifetime.signal,
      };
    }

    it('records the base of each drafted path, publishes the draft, and drops the published rows', async () => {
      const edited = file(page.path, 'two');
      const added = file('pages/added.page.json', 'added');
      expect(
        await directory.mutate(
          [
            { write: { ...edited, condition: { ifMatch: page.hash } } },
            { write: { ...added, condition: { ifAbsent: {} } } },
            { delete: { path: query.path, condition: { ifMatch: query.hash } } },
          ],
          lifetime.signal,
        ),
      ).toEqual([{ success: {} }, { success: {} }, { success: {} }]);
      expect(Object.fromEntries(await draft.bases(lifetime.signal))).toEqual({
        [added.path]: null,
        [page.path]: page.hash,
        [query.path]: query.hash,
      });

      const result = await publishDraft(options());
      expect('published' in result && result.published.changes).toEqual([
        { path: added.path, kind: 'added' },
        { path: page.path, kind: 'modified' },
        { path: query.path, kind: 'deleted' },
      ]);
      expect(serializeListing(await draft.list(ALL_FILES, null, lifetime.signal))).toEqual({});
      expect(Object.fromEntries(await draft.bases(lifetime.signal))).toEqual({});
      const snapshot = await history.snapshot(lifetime.signal);
      expect(
        Object.fromEntries([...snapshot.content.entries.values()].map((e) => [e.path, e.hash])),
      ).toEqual({ [added.path]: added.hash, [page.path]: edited.hash });
    });

    it('reports a conflict for a draft change to a file someone else published since, and plans it with ours', async () => {
      await directory.mutate(
        [{ write: { ...file(page.path, 'mine'), condition: { ifMatch: page.hash } } }],
        lifetime.signal,
      );
      await publish([file(page.path, 'theirs'), query]);

      const refused = await publishDraft(options());
      expect('conflicted' in refused && refused.conflicted.conflicts).toEqual([
        { kind: 'both-edited', path: page.path },
      ]);
      const planned = await planPublication({ ...options(), conflicts: 'ours' });
      expect({ changes: planned.plan.changes, conflicts: planned.conflicts }).toEqual({
        changes: [{ path: page.path, kind: 'modified' }],
        conflicts: [{ kind: 'both-edited', path: page.path }],
      });
    });

    it('keeps a row written after the plan, with the published file as its base', async () => {
      const first = file(page.path, 'first');
      const second = file(page.path, 'second');
      await draft.apply([{ write: second, base: page.hash }], lifetime.signal);
      await draft.settle(
        { published: [{ path: page.path, hash: first.hash }], deleted: [], revision: { at: null } },
        lifetime.signal,
      );
      expect(serializeListing(await draft.list(ALL_FILES, null, lifetime.signal))).toEqual({
        [page.path]: second.hash,
      });
      expect(Object.fromEntries(await draft.bases(lifetime.signal))).toEqual({
        [page.path]: first.hash,
      });
    });

    it("records the deployment's hash with ours, and drops the draft row with theirs", async () => {
      const mine = file(page.path, 'mine');
      await directory.mutate(
        [
          { write: { ...mine, condition: { ifMatch: page.hash } } },
          { delete: { path: query.path, condition: { ifMatch: query.hash } } },
        ],
        lifetime.signal,
      );
      const theirs = file(page.path, 'theirs');
      const theirQuery = file(query.path, 'SELECT 2');
      await publish([theirs, theirQuery]);

      expect(
        await draft.resolve(
          [
            { ours: { path: page.path, base: theirs.hash } },
            { theirs: { path: query.path, file: theirQuery, expected: null } },
            // The draft has no row for this path, which does not match `expected`.
            { theirs: { path: 'pages/other.page.json', file: null, expected: page.hash } },
          ],
          'r1',
          lifetime.signal,
        ),
      ).toMatchObject([{ success: {} }, { success: {} }, { error: { name: 'StaleContentError' } }]);
      expect({
        rows: serializeListing(await draft.list(ALL_FILES, null, lifetime.signal)),
        bases: Object.fromEntries(await draft.bases(lifetime.signal)),
      }).toEqual({
        rows: { [page.path]: mine.hash },
        bases: { [page.path]: theirs.hash },
      });
      const published = await publishDraft(options());
      expect('published' in published && published.published.changes).toEqual([
        { path: page.path, kind: 'modified' },
      ]);
    });
  });
});
