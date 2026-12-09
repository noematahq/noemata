import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FileStoreNotInitializedError,
  FileStoreWorkingDirectory,
  HARD_DELETED,
  REPO_NAMESPACE,
  SHARED_NAMESPACE,
  SOFT_DELETED,
  VERSION_MUTABLE,
  type FileStoreNamespace,
} from '@noemata/cwd/file_store';
import type { FileEncryption } from '@noemata/cwd/file_store/encryption';
import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import {
  withHash,
  textContents,
  FileContentsKindError,
  StaleContentError,
} from '@noemata/cwd/file_system';
import { runWorkingDirectoryContractTests } from '@noemata/cwd/working_directory/test_suite';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { createTestClient } from '../../shared/testing/test_client.ts';
import { uniqueTestPrefix } from '../../shared/testing/unique_test_prefix.ts';
import {
  HTTP_MAX_FIELD_VALUE_SIZE,
  largestArrayParameterBytes,
} from '../client/testing/array_parameter_bytes.ts';
import {
  AreaOutsideSharedNamespaceError,
  VersionInExpiringAreaError,
} from './clickhouse_file_store_errors.ts';
import { ClickHouseFileStoreClient } from './create_clickhouse_file_store_client.ts';

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

const TEST_USERNAME = 'tester';
const TEST_DATABASE = 'default';

let client: ClickHouseClientLike;

beforeAll(() => {
  client = createTestClient();
});

afterAll(async () => {
  await client.close();
});

async function dropTables(prefix: string): Promise<void> {
  // Tables are created lazily on first write; missing-table drops are no-ops.
  // `allSettled` so a single drop failure (e.g. a still-running merge holding
  // a lock) doesn't reject and stall the next test's setup.
  await Promise.allSettled([
    client.command({ query: `DROP TABLE IF EXISTS ${prefix}_file_versions` }),
    client.command({ query: `DROP TABLE IF EXISTS ${prefix}_file_blobs` }),
  ]);
}

describe('ClickHouseFileStoreClient + FileStoreWorkingDirectory', () => {
  runWorkingDirectoryContractTests({
    create: async () => {
      const prefix = uniqueTestPrefix('cfs_test');
      const fileStore = new ClickHouseFileStoreClient({
        client,
        prefix,
        username: TEST_USERNAME,
        encryption: null,
        coordination: temporaryLocalCoordinator(),
        areas: [],
        database: TEST_DATABASE,
      });
      await fileStore.ensureSchema();
      const wd = new FileStoreWorkingDirectory({
        fileStore,
      });
      return { wd, dispose: () => dropTables(prefix) };
    },
  });
});

describe('ClickHouseFileStoreClient revisions', () => {
  it('reads encrypted pinned revisions after a path changes', async (t) => {
    const { fs, dispose } = await createFileStore({ encryption: xorEncryption });
    const lifetime = new AbortController();
    t.onTestFinished(async () => {
      lifetime.abort();
      await dispose();
    });
    const directory = new FileStoreWorkingDirectory({
      fileStore: fs,
    });
    const original = withHash({ path: 'same.txt', contents: { string: 'original' } });
    await directory.write({ ...original, condition: { always: {} } }, signal);
    await directory.write(
      {
        ...withHash({ path: 'same.txt', contents: { string: 'new' } }),
        condition: { always: {} },
      },
      signal,
    );
    const results = await fs.readRevisions(
      SHARED_NAMESPACE,
      [original, { path: 'missing.txt', hash: original.hash }],
      lifetime.signal,
    );
    expect(results[0]).toEqual({ file: original });
    expect(results[1]).toHaveProperty('error');
    lifetime.abort();
    await expect(fs.readRevisions(SHARED_NAMESPACE, [original], lifetime.signal)).rejects.toThrow();
  });

  it('reads a blob only in a namespace with a version row for its path and hash', async (t) => {
    const { fs, dispose } = await createFileStore({ encryption: null });
    t.onTestFinished(dispose);
    const secret = withHash({ path: '@frames/secret.sql', contents: { string: 'SELECT 42' } });
    await fs.write(
      { ...secret, namespace: '~bob', version: VERSION_MUTABLE, condition: { always: {} } },
      signal,
    );
    const readIn = async (namespace: FileStoreNamespace) => {
      const [result] = await fs.readRevisions(namespace, [secret], signal);
      return 'file' in result! ? textContents(result.file.contents) : result!.error.name;
    };
    const [bob, alice, repository] = await Promise.all(
      (['~bob', '~alice', REPO_NAMESPACE] as const).map(readIn),
    );
    const before = { bob, alice, repository };
    // A repository version row for the file refers to the blob that bob wrote.
    await fs.bulk(
      [
        {
          version: {
            path: secret.path,
            hash: secret.hash,
            namespace: REPO_NAMESPACE,
            version: 'r1',
          },
        },
      ],
      true,
      signal,
    );
    expect({ before, repository: await readIn(REPO_NAMESPACE) }).toEqual({
      before: { bob: 'SELECT 42', alice: 'FileNotFoundError', repository: 'FileNotFoundError' },
      repository: 'SELECT 42',
    });
  });
});

describe('ClickHouseFileStoreClient — wide calls', () => {
  it('splits reads and conditional deletes so no array parameter exceeds the server limit', async (t) => {
    const { fs, dispose } = await createFileStore({ encryption: null });
    const query = vi.spyOn(client, 'query');
    t.onTestFinished(async () => {
      query.mockRestore();
      await dispose();
    });
    const files = Array.from({ length: 2000 }, (unused, index) =>
      withHash({
        path: `@frames/@pack/detections/rules/rule-${index}/.shared/workflows/detect/data/payload.json`,
        contents: { string: `payload ${index}` },
      }),
    );
    const at = { namespace: SHARED_NAMESPACE, version: VERSION_MUTABLE } as const;
    const succeeded = (results: readonly object[]) =>
      results.filter((result) => 'success' in result).length;

    const written = await fs.bulk(
      files.map((file) => ({ write: { ...file, ...at, condition: { always: {} } } })),
      true,
      signal,
    );
    const reads = await fs.bulk(
      files.map(({ path }) => ({ read: { path, ...at } })),
      false,
      signal,
    );
    const statementsBeforeRevisions = query.mock.calls.length;
    // Repeated entries occur in batches after their first occurrence.
    const revisions = await fs.readRevisions(
      SHARED_NAMESPACE,
      [...files, ...files.slice(0, 10)],
      signal,
    );
    const blobsRequested = query.mock.calls
      .slice(statementsBeforeRevisions)
      .flatMap(([options]) => (options.query_params as { entryHashes: string[] }).entryHashes);
    const deleted = await fs.bulk(
      files.map(({ path, hash }) => ({
        delete: { path, ...at, deletion: HARD_DELETED, condition: { ifMatch: hash } },
      })),
      true,
      signal,
    );
    const remaining = await fs.bulk(
      files.map(({ path }) => ({ exists: { path, ...at } })),
      false,
      signal,
    );

    expect({
      written: succeeded(written),
      read: reads.flatMap((result) =>
        'success' in result && 'read' in result.success
          ? [textContents(result.success.read.contents)]
          : [],
      ),
      revisions: revisions.filter((result) => 'file' in result).length,
      blobsRequested: blobsRequested.length,
      deleted: succeeded(deleted),
      remaining: remaining.filter(
        (result) =>
          'success' in result && 'exists' in result.success && result.success.exists.exists,
      ).length,
      withinLimit: query.mock.calls.every(
        ([options]) =>
          largestArrayParameterBytes(options.query_params) <= HTTP_MAX_FIELD_VALUE_SIZE,
      ),
    }).toEqual({
      written: 2000,
      read: files.map((file) => textContents(file.contents)),
      revisions: 2010,
      blobsRequested: 2000,
      deleted: 2000,
      remaining: 0,
      withinLimit: true,
    });
  });
});

/**
 * Deterministic XOR-based encryption for tests. Inverse-symmetric so encrypt
 * and decrypt are the same operation. Real implementations would use AEAD;
 * this is just enough to verify the FileStoreClient is round-tripping through the
 * encryption interface and not bypassing it.
 */
const TEST_XOR_BYTE = 0x42;
const TEST_KEY_ID = 'deployment' as const;
const xorEncryption: FileEncryption = {
  resolveKeyID: () => TEST_KEY_ID,
  encrypt: (_keyID, plaintext) => Uint8Array.from(plaintext, (b) => b ^ TEST_XOR_BYTE),
  decrypt: (_keyID, encrypted) => Uint8Array.from(encrypted, (b) => b ^ TEST_XOR_BYTE),
};

async function createFileStore(options: { encryption: FileEncryption | null }): Promise<{
  fs: ClickHouseFileStoreClient;
  prefix: string;
  dispose: () => Promise<void>;
}> {
  const prefix = uniqueTestPrefix('cfs_test');
  const fs = new ClickHouseFileStoreClient({
    client,
    prefix,
    username: TEST_USERNAME,
    encryption: options.encryption,
    coordination: null,
    areas: [],
    database: TEST_DATABASE,
  });
  await fs.ensureSchema();
  return { fs, prefix, dispose: () => dropTables(prefix) };
}

describe('ClickHouseFileStoreClient — encryption', () => {
  it('round-trips encrypted contents through write + read', async () => {
    const { fs, dispose } = await createFileStore({ encryption: xorEncryption });
    try {
      const text = 'secret content ✨';
      await fs.write(
        withHash({
          path: 'secret.txt',
          contents: { string: text },
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );

      const file = await fs.read(
        {
          path: 'secret.txt',
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
        },
        signal,
      );
      expect(textContents(file.contents)).toBe(text);
    } finally {
      await dispose();
    }
  });

  it('persists ciphertext, not plaintext, in the blob row', async () => {
    const { fs, prefix, dispose } = await createFileStore({ encryption: xorEncryption });
    try {
      const text = 'searchable token unique-marker';
      await fs.write(
        withHash({
          path: 'secret.txt',
          contents: { string: text },
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );

      const blobRows = await client
        .query({
          query: `SELECT key_id, contents, text_contents FROM ${prefix}_file_blobs`,
          format: 'JSONEachRow',
        })
        .then((rs) => rs.json<{ key_id: string; contents: string; text_contents: string }>());

      expect(blobRows).toHaveLength(1);
      const row = blobRows[0]!;
      // Encryption metadata is recorded.
      expect(row.key_id).toBe(TEST_KEY_ID);
      // text_contents is left empty for encrypted blobs — putting plaintext in
      // the full-text index would defeat the purpose of encrypting at rest.
      expect(row.text_contents).toBe('');
      // Stored contents are not the plaintext (base64-encoded ciphertext).
      expect(row.contents).not.toBe(text);
    } finally {
      await dispose();
    }
  });

  it('does not surface encrypted contents to search', async () => {
    const { fs, dispose } = await createFileStore({ encryption: xorEncryption });
    try {
      await fs.write(
        withHash({
          path: 'secret.txt',
          contents: { string: 'find this token' },
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );

      const result = await fs.search(
        {
          match: 'token',
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
        },
        signal,
      );
      expect(result.items).toEqual([]);
    } finally {
      await dispose();
    }
  });
});

describe('ClickHouseFileStoreClient — version op', () => {
  it('publishes an existing hash at a new version without re-uploading the blob', async () => {
    const { fs, prefix, dispose } = await createFileStore({ encryption: null });
    try {
      const text = 'shared content';
      const v1 = 'commit-uuid-1';
      const v2 = 'commit-uuid-2';

      const written = await fs.write(
        withHash({
          path: 'a.txt',
          contents: { string: text },
          version: v1,
          namespace: REPO_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );

      // Re-tag the same hash at a new commit — no blob INSERT needed.
      await fs.version(
        {
          path: 'a.txt',
          version: v2,
          hash: written.hash,
          namespace: REPO_NAMESPACE,
        },
        signal,
      );

      const fileV1 = await fs.read(
        {
          path: 'a.txt',
          version: v1,
          namespace: REPO_NAMESPACE,
        },
        signal,
      );
      const fileV2 = await fs.read(
        {
          path: 'a.txt',
          version: v2,
          namespace: REPO_NAMESPACE,
        },
        signal,
      );
      expect(textContents(fileV1.contents)).toBe(text);
      expect(textContents(fileV2.contents)).toBe(text);
      expect(fileV1.hash).toBe(fileV2.hash);

      // Only one blob row was inserted (the original write).
      const blobCount = await client
        .query({
          query: `SELECT count() AS n FROM ${prefix}_file_blobs`,
          format: 'JSONEachRow',
        })
        .then((rs) => rs.json<{ n: string }>());
      expect(Number(blobCount[0]!.n)).toBe(1);
    } finally {
      await dispose();
    }
  });
});

describe('ClickHouseFileStoreClient — namespace overlay', () => {
  it('namespace array prioritizes earlier entries over later ones', async () => {
    const { fs, dispose } = await createFileStore({ encryption: null });
    try {
      // Same path, two namespaces, different content.
      await fs.write(
        withHash({
          path: 'overlay.txt',
          contents: { string: 'shared layer' },
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );
      await fs.write(
        withHash({
          path: 'overlay.txt',
          contents: { string: 'user layer' },
          version: VERSION_MUTABLE,
          namespace: `~${TEST_USERNAME}`,
          condition: { always: {} },
        }),
        signal,
      );

      const userFirst = await fs.read(
        {
          path: 'overlay.txt',
          version: VERSION_MUTABLE,
          namespace: [`~${TEST_USERNAME}`, SHARED_NAMESPACE],
        },
        signal,
      );
      expect(textContents(userFirst.contents)).toBe('user layer');

      const sharedFirst = await fs.read(
        {
          path: 'overlay.txt',
          version: VERSION_MUTABLE,
          namespace: [SHARED_NAMESPACE, `~${TEST_USERNAME}`],
        },
        signal,
      );
      expect(textContents(sharedFirst.contents)).toBe('shared layer');
    } finally {
      await dispose();
    }
  });
});

describe('ClickHouseFileStoreClient — soft vs hard delete', () => {
  it('soft delete keeps the row visible to find with SOFT_DELETED', async () => {
    const { fs, dispose } = await createFileStore({ encryption: null });
    try {
      await fs.write(
        withHash({
          path: 'tmp.txt',
          contents: { string: 'x' },
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );
      await fs.delete(
        {
          path: 'tmp.txt',
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          deletion: SOFT_DELETED,
          condition: { always: {} },
        },
        signal,
      );

      const visible = await fs.find(
        {
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          deletions: SOFT_DELETED,
        },
        signal,
      );
      const tmp = visible.items.find((item) => item.entry.path === 'tmp.txt');
      expect(tmp).toBeDefined();
      expect(tmp && 'deleted' in tmp.entry && tmp.entry.deleted).toBe(true);
    } finally {
      await dispose();
    }
  });

  it('hard delete collapses the row out of FINAL — invisible even to soft-aware finds', async () => {
    const { fs, dispose } = await createFileStore({ encryption: null });
    try {
      await fs.write(
        withHash({
          path: 'tmp.txt',
          contents: { string: 'x' },
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );
      await fs.delete(
        {
          path: 'tmp.txt',
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          deletion: HARD_DELETED,
          condition: { always: {} },
        },
        signal,
      );

      const result = await fs.find(
        {
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          deletions: SOFT_DELETED,
        },
        signal,
      );
      expect(result.items.find((item) => item.entry.path === 'tmp.txt')).toBeUndefined();
      // And exists() agrees.
      const exists = await fs.exists(
        {
          path: 'tmp.txt',
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
        },
        signal,
      );
      expect(exists.exists).toBe(false);
    } finally {
      await dispose();
    }
  });
});

describe('ClickHouseFileStoreClient — areas (retention + indexing)', () => {
  const JOURNAL_AREA = {
    id: 'journal',
    pattern: '**/.shared/workflows/*/*/runs/**',
    retention: { expire_after: { days: 30 } },
    indexed: false,
    consistency: 'eventual',
  } as const;

  async function createAreaStore(areas: readonly FileStoreArea[] = [JOURNAL_AREA]) {
    const prefix = uniqueTestPrefix('cfs_test');
    const fs = new ClickHouseFileStoreClient({
      client,
      prefix,
      username: TEST_USERNAME,
      encryption: null,
      coordination: null,
      areas,
      database: TEST_DATABASE,
    });
    await fs.ensureSchema();
    return { fs, prefix, dispose: () => dropTables(prefix) };
  }

  it('renders expiring areas into the TTL of both tables, idempotently', async () => {
    const { fs, prefix, dispose } = await createAreaStore();
    try {
      await fs.ensureSchema();
      // Re-running with the same areas must be a no-op, not an error.
      await fs.ensureSchema();

      const ddl = async (table: string) =>
        client
          .query({ query: `SHOW CREATE TABLE ${TEST_DATABASE}.${table}`, format: 'JSONEachRow' })
          .then((rs) => rs.json<{ statement: string }>())
          .then((rows) => rows[0]!.statement);

      const versions = await ddl(`${prefix}_file_versions`);
      expect(versions).toContain('TTL');
      expect(versions).toContain('match(path');
      expect(versions).toContain('workflows');
      expect(versions).toContain('toIntervalDay(30)');
      const blobs = await ddl(`${prefix}_file_blobs`);
      expect(blobs).toContain('_written_at');
      expect(blobs).toContain('match(path');
    } finally {
      await dispose();
    }
  });

  it('classifies files of an area added to an existing store', async () => {
    const { fs, prefix, dispose } = await createAreaStore();
    const REVISIONS_AREA = {
      id: 'revisions',
      pattern: '.shared/deployment/revisions/*.json',
      retention: { forever: {} },
      indexed: false,
      consistency: 'eventual',
    } as const;
    try {
      await fs.ensureSchema();
      const upgraded = new ClickHouseFileStoreClient({
        client,
        prefix,
        username: TEST_USERNAME,
        encryption: null,
        coordination: null,
        areas: [JOURNAL_AREA, REVISIONS_AREA],
        database: TEST_DATABASE,
      });
      await upgraded.ensureSchema();

      const file = withHash({
        path: '.shared/deployment/revisions/one.json',
        contents: { string: '{}' },
      });
      await upgraded.write(
        {
          ...file,
          condition: { always: {} },
          namespace: 'shared',
          version: VERSION_MUTABLE,
        },
        signal,
      );
      const stored = await client
        .query({
          query: `SELECT DISTINCT area FROM ${TEST_DATABASE}.${prefix}_file_versions WHERE path = {path:String}`,
          query_params: { path: file.path },
          format: 'JSONEachRow',
        })
        .then((rs) => rs.json<{ area: string }>());
      expect(stored).toEqual([{ area: 'revisions' }]);
      const read = await upgraded.read(
        {
          path: file.path,
          namespace: 'shared',
          version: VERSION_MUTABLE,
        },
        signal,
      );
      expect(read.hash).toBe(file.hash);
    } finally {
      await dispose();
    }
  });

  it('renders an expiring universal pattern as an unconditional TTL', async () => {
    const { fs, prefix, dispose } = await createAreaStore([
      {
        id: 'all_files',
        pattern: '**',
        retention: { expire_after: { days: 7 } },
        indexed: false,
        consistency: 'eventual',
      },
    ]);
    try {
      await fs.ensureSchema();
      const versions = await client
        .query({
          query: `SHOW CREATE TABLE ${TEST_DATABASE}.${prefix}_file_versions`,
          format: 'JSONEachRow',
        })
        .then((rs) => rs.json<{ statement: string }>())
        .then((rows) => rows[0]!.statement);
      expect(versions).toContain('toIntervalDay(7)');
      expect(versions).toMatch(/WHERE 1(?:\D|$)/);
    } finally {
      await dispose();
    }
  });

  it('applies first-match precedence to overlapping TTL and indexing patterns', async () => {
    const protectedPath =
      '@frames/team/service.frame.json/.shared/workflows/check/errors/runs/keep.json';
    const protectedArea = {
      id: 'protected',
      pattern: protectedPath,
      retention: { forever: {} },
      indexed: true,
      consistency: 'eventual',
    } as const;
    const { fs, prefix, dispose } = await createAreaStore([protectedArea, JOURNAL_AREA]);
    try {
      await fs.ensureSchema();
      const versions = await client
        .query({
          query: `SHOW CREATE TABLE ${TEST_DATABASE}.${prefix}_file_versions`,
          format: 'JSONEachRow',
        })
        .then((rs) => rs.json<{ statement: string }>())
        .then((rows) => rows[0]!.statement);
      expect(versions).toContain('NOT');
      expect(versions).toContain(protectedPath);

      await fs.write(
        withHash({
          path: protectedPath,
          contents: { string: 'protected-token' },
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );
      const found = await fs.search(
        { match: 'protected-token', namespace: null, version: null },
        signal,
      );
      expect(found.items.map((item) => item.entry.path)).toEqual([protectedPath]);
    } finally {
      await dispose();
    }
  });

  it('refuses a version op inside an expiring area', async () => {
    const { fs, dispose } = await createAreaStore();
    try {
      const written = await fs.write(
        withHash({
          path: '@frames/team/service.frame.json/.shared/workflows/check/errors/runs/r/meta.json',
          contents: { string: '{}' },
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );
      // A republished version row would expire on its own `created_at` while
      // the blob it names expires on the original write.
      await expect(
        fs.version(
          {
            path: '@frames/team/service.frame.json/.shared/workflows/check/errors/runs/r/meta.json',
            version: 'commit-1',
            hash: written.hash,
            namespace: SHARED_NAMESPACE,
          },
          signal,
        ),
      ).rejects.toSatisfy(VersionInExpiringAreaError.is);
    } finally {
      await dispose();
    }
  });

  it('refuses area paths outside the shared namespace and finds repository files', async () => {
    const { fs, dispose } = await createAreaStore();
    try {
      const journalPath =
        '@frames/team/service.frame.json/.shared/workflows/check/errors/runs/r/meta.json';
      const at = { version: VERSION_MUTABLE, namespace: REPO_NAMESPACE } as const;
      const written = await fs.write(
        withHash({
          path: 'frame.json',
          contents: { string: '{}' },
          ...at,
          condition: { always: {} },
        }),
        signal,
      );
      const results = await fs.bulk(
        [
          {
            write: withHash({
              path: journalPath,
              contents: { string: '{}' },
              ...at,
              condition: { always: {} },
            }),
          },
          {
            delete: {
              path: journalPath,
              ...at,
              deletion: SOFT_DELETED,
              condition: { always: {} },
            },
          },
          { version: { path: 'frame.json', ...at, version: 'commit-1', hash: written.hash } },
        ],
        false,
        signal,
      );
      expect(
        results.map((result) =>
          'error' in result ? AreaOutsideSharedNamespaceError.is(result.error) : 'ok',
        ),
      ).toEqual([true, true, 'ok']);
      const found = await fs.find({ ...at, deletions: SOFT_DELETED }, signal);
      expect(found.items.map((item) => item.entry.path)).toEqual(['frame.json']);
    } finally {
      await dispose();
    }
  });

  it('keeps indexed:false area contents out of text_contents and search', async () => {
    const { fs, prefix, dispose } = await createAreaStore();
    try {
      const write = (path: string, text: string) =>
        fs.write(
          withHash({
            path,
            contents: { string: text },
            version: VERSION_MUTABLE,
            namespace: SHARED_NAMESPACE,
            condition: { always: {} },
          }),
          signal,
        );
      const journalPath =
        '@frames/team/service.frame.json/.shared/workflows/check/errors/runs/r1/steps/0000.json';
      await write(journalPath, '{"marker":"journal-token"}');
      await write('notes.md', 'an authored journal-token mention');

      const rows = await client
        .query({
          query: `SELECT path, text_contents FROM ${prefix}_file_blobs ORDER BY path`,
          format: 'JSONEachRow',
        })
        .then((rs) => rs.json<{ path: string; text_contents: string }>());
      expect(Object.fromEntries(rows.map((row) => [row.path, row.text_contents !== '']))).toEqual({
        [journalPath]: false,
        'notes.md': true,
      });

      // The area file still round-trips; it is only invisible to search.
      const read = await fs.read(
        {
          path: journalPath,
          namespace: SHARED_NAMESPACE,
          version: VERSION_MUTABLE,
        },
        signal,
      );
      expect(textContents(read.contents)).toBe('{"marker":"journal-token"}');
      const found = await fs.search(
        { match: 'journal-token', namespace: null, version: null },
        signal,
      );
      expect(found.items.map((item) => item.entry.path)).toEqual(['notes.md']);
    } finally {
      await dispose();
    }
  });
});

describe('ClickHouseFileStoreClient — ifAbsent coordination', () => {
  it('reads existence after a delayed claim observes another creator release it', async () => {
    const prefix = uniqueTestPrefix('cfs_delayed_claim');
    const coordination = temporaryLocalCoordinator();
    const fileStore = new ClickHouseFileStoreClient({
      client,
      prefix,
      username: TEST_USERNAME,
      encryption: null,
      coordination,
      areas: [],
      database: TEST_DATABASE,
    });
    await fileStore.ensureSchema();
    const firstWaiting = Promise.withResolvers<void>();
    const secondWaiting = Promise.withResolvers<void>();
    const firstFinished = Promise.withResolvers<void>();
    const claimMany = coordination.claimMany.bind(coordination);
    let calls = 0;
    const spy = vi.spyOn(coordination, 'claimMany').mockImplementation(async (claims, options) => {
      if (++calls === 1) {
        firstWaiting.resolve();
        await secondWaiting.promise;
      } else {
        secondWaiting.resolve();
        await firstFinished.promise;
      }
      return claimMany(claims, options);
    });
    const attempt = (contents: string) =>
      fileStore.write(
        withHash({
          path: 'delayed.txt',
          contents: { string: contents },
          condition: { ifAbsent: {} },
          namespace: SHARED_NAMESPACE,
          version: VERSION_MUTABLE,
        }),
        signal,
      );
    try {
      const first = attempt('first').finally(() => firstFinished.resolve());
      await firstWaiting.promise;
      const results = await Promise.allSettled([first, attempt('second')]);
      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
      expect(results[1]).toMatchObject({ reason: expect.toSatisfy(StaleContentError.is) });
      const survivor = await fileStore.read(
        {
          path: 'delayed.txt',
          namespace: SHARED_NAMESPACE,
          version: VERSION_MUTABLE,
        },
        signal,
      );
      expect(textContents(survivor.contents)).toBe('first');
    } finally {
      spy.mockRestore();
      await dropTables(prefix);
    }
  });

  it.each([1, 100])(
    'uses one metadata lookup for %i creates and an existence check',
    async (size) => {
      const prefix = uniqueTestPrefix('cfs_query_budget');
      const fileStore = new ClickHouseFileStoreClient({
        client,
        prefix,
        username: TEST_USERNAME,
        encryption: null,
        coordination: temporaryLocalCoordinator(),
        areas: [],
        database: TEST_DATABASE,
      });
      await fileStore.ensureSchema();
      const query = vi.spyOn(client, 'query');
      try {
        const results = await fileStore.bulk(
          [
            ...Array.from({ length: size }, (_, index) => ({
              write: withHash({
                path: `batch/${index}.txt`,
                contents: { string: 'created' },
                condition: { ifAbsent: {} },
                namespace: SHARED_NAMESPACE,
                version: VERSION_MUTABLE,
              }),
            })),
            {
              exists: {
                path: 'missing.txt',
                namespace: SHARED_NAMESPACE,
                version: VERSION_MUTABLE,
              },
            },
          ],
          true,
          signal,
        );
        expect(results).toHaveLength(size + 1);
        expect(query).toHaveBeenCalledTimes(1);
      } finally {
        query.mockRestore();
        await dropTables(prefix);
      }
    },
  );

  it('releases a claim after a failed preflight read so an immediate retry succeeds', async () => {
    const prefix = uniqueTestPrefix('cfs_failed_preflight');
    const coordination = temporaryLocalCoordinator();
    const fileStore = new ClickHouseFileStoreClient({
      client,
      prefix,
      username: TEST_USERNAME,
      encryption: null,
      coordination,
      areas: [],
      database: TEST_DATABASE,
    });
    await fileStore.ensureSchema();
    const write = withHash({
      path: 'retry.txt',
      contents: { string: 'created' },
      condition: { ifAbsent: {} },
      namespace: SHARED_NAMESPACE,
      version: VERSION_MUTABLE,
    });
    const failure = new Error('preflight connection interrupted');
    const query = vi.spyOn(client, 'query').mockRejectedValueOnce(failure);
    const release = vi.spyOn(coordination, 'unclaimMany');
    try {
      await expect(fileStore.write(write, signal)).rejects.toThrow(failure);
      expect(release).toHaveBeenCalledTimes(1);
      await expect(fileStore.write(write, signal)).resolves.toBeTruthy();
      const result = await fileStore.read(
        {
          path: write.path,
          namespace: write.namespace,
          version: write.version,
        },
        signal,
      );
      expect(textContents(result.contents)).toBe('created');
    } finally {
      query.mockRestore();
      release.mockRestore();
      await dropTables(prefix);
    }
  });

  it('serializes concurrent creates: exactly one of a racing pair wins', async () => {
    const prefix = uniqueTestPrefix('cfs_test');
    const fileStore = new ClickHouseFileStoreClient({
      client,
      prefix,
      username: TEST_USERNAME,
      encryption: null,
      coordination: temporaryLocalCoordinator(),
      areas: [],
      database: TEST_DATABASE,
    });
    await fileStore.ensureSchema();
    try {
      const attempt = (contents: string) =>
        fileStore.write(
          withHash({
            path: 'race.txt',
            contents: { string: contents },
            condition: { ifAbsent: {} },
            namespace: 'shared',
            version: '0',
          }),
          signal,
        );
      const results = await Promise.allSettled([attempt('a'), attempt('b')]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      expect(fulfilled).toHaveLength(1);
      const survivor = await fileStore.read(
        {
          path: 'race.txt',
          namespace: 'shared',
          version: '0',
        },
        signal,
      );
      expect(['a', 'b']).toContain(textContents(survivor.contents));
    } finally {
      await dropTables(prefix);
    }
  });

  it('lets exactly one of two creates of one path in a single bulk through', async () => {
    const prefix = uniqueTestPrefix('cfs_test');
    const fileStore = new ClickHouseFileStoreClient({
      client,
      prefix,
      username: TEST_USERNAME,
      encryption: null,
      coordination: temporaryLocalCoordinator(),
      areas: [],
      database: TEST_DATABASE,
    });
    await fileStore.ensureSchema();
    try {
      // The coordinator answers once per key; the store must reject the duplicate slot.
      const create = (contents: string) => ({
        write: withHash({
          path: 'twice.txt',
          contents: { string: contents },
          condition: { ifAbsent: {} },
          namespace: 'shared',
          version: '0',
        }),
      });
      const results = await fileStore.bulk([create('first'), create('second')], false, signal);
      expect(results.map((result) => ('error' in result ? 'error' : 'success'))).toEqual([
        'success',
        'error',
      ]);
      expect(results[1]).toMatchObject({ error: expect.toSatisfy(StaleContentError.is) });
      const survivor = await fileStore.read(
        {
          path: 'twice.txt',
          namespace: 'shared',
          version: '0',
        },
        signal,
      );
      expect(textContents(survivor.contents)).toBe('first');
    } finally {
      await dropTables(prefix);
    }
  });

  it('hands the claim back once the insert settles, so a re-create after a delete proceeds', async () => {
    const prefix = uniqueTestPrefix('cfs_test');
    const fileStore = new ClickHouseFileStoreClient({
      client,
      prefix,
      username: TEST_USERNAME,
      encryption: null,
      coordination: temporaryLocalCoordinator(),
      areas: [],
      database: TEST_DATABASE,
    });
    await fileStore.ensureSchema();
    try {
      const create = (contents: string) =>
        fileStore.write(
          withHash({
            path: 'room.md',
            contents: { string: contents },
            condition: { ifAbsent: {} },
            namespace: 'shared',
            version: '0',
          }),
          signal,
        );
      await create('first');
      await fileStore.delete(
        {
          path: 'room.md',
          namespace: 'shared',
          version: '0',
          deletion: HARD_DELETED,
          condition: { always: {} },
        },
        signal,
      );
      // Inside the claim's TTL: only a released claim lets this through.
      await create('second');
      const survivor = await fileStore.read(
        { path: 'room.md', namespace: 'shared', version: '0' },
        signal,
      );
      expect(textContents(survivor.contents)).toBe('second');
    } finally {
      await dropTables(prefix);
    }
  });

  it('rejects contents whose variant contradicts the path', async () => {
    const { fs, dispose } = await createFileStore({ encryption: null });
    try {
      await expect(
        fs.write(
          withHash({
            path: 'steps/0000.arrow',
            contents: { string: 'not bytes' },
            version: VERSION_MUTABLE,
            namespace: SHARED_NAMESPACE,
            condition: { always: {} },
          }),
          signal,
        ),
      ).rejects.toSatisfy(FileContentsKindError.is);
      await expect(
        fs.write(
          withHash({
            path: 'ok.txt',
            contents: { string: 'fine' },
            version: VERSION_MUTABLE,
            namespace: SHARED_NAMESPACE,
            condition: { always: {} },
          }),
          signal,
        ),
      ).resolves.toBeTruthy();
    } finally {
      await dispose();
    }
  });
});

describe('ClickHouseFileStoreClient — schema', () => {
  it('refuses reads and writes until ensureSchema creates the database and tables', async () => {
    const prefix = uniqueTestPrefix('cfs_test');
    const database = `${prefix}_db`;
    const fs = new ClickHouseFileStoreClient({
      client,
      prefix,
      username: TEST_USERNAME,
      encryption: null,
      coordination: null,
      areas: [],
      database,
    });
    const text = 'written after the schema was applied';
    const write = () =>
      fs.write(
        withHash({
          path: 'a.txt',
          contents: { string: text },
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: { always: {} },
        }),
        signal,
      );
    const read = () =>
      fs.read({ path: 'a.txt', version: VERSION_MUTABLE, namespace: SHARED_NAMESPACE }, signal);
    try {
      // Neither the database nor the tables exist: the client reports it and creates nothing.
      await expect(read()).rejects.toSatisfy(FileStoreNotInitializedError.is);
      await expect(write()).rejects.toSatisfy(FileStoreNotInitializedError.is);
      const [{ n }] = await client
        .query({
          query: `SELECT count() AS n FROM system.databases WHERE name = '${database}'`,
          format: 'JSONEachRow',
        })
        .then((rs) => rs.json<{ n: number | string }>());
      expect(Number(n)).toBe(0);

      await fs.ensureSchema();
      await write();
      expect(textContents((await read()).contents)).toBe(text);
    } finally {
      await client.command({ query: `DROP DATABASE IF EXISTS ${database}` });
    }
  });
});
