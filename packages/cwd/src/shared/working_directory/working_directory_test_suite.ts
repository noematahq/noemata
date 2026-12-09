import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileNotFoundError, StaleContentError } from '../file_system/file_errors.ts';
import { hashFileContents, withHash } from '../file_system/file_hash.ts';
import { textContents } from '../file_system/file_contents.ts';
import type { WorkingDirectory } from './working_directory.ts';

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

interface WorkingDirectoryTestContext {
  wd: WorkingDirectory;
  dispose?: () => Promise<void>;
}

export interface RunWorkingDirectoryContractTestsOptions {
  /**
   * Produce a fresh, empty `WorkingDirectory` for each test case. Any
   * resources allocated should be released by the optional `dispose` returned
   * alongside it.
   */
  create: () => Promise<WorkingDirectoryTestContext>;
}

const ALWAYS = { always: {} } as const;

/**
 * Suite of contract tests every `WorkingDirectory` implementation MUST
 * satisfy. Implementations import this and invoke it with their own factory:
 *
 * ```ts
 * runWorkingDirectoryContractTests({
 *   create: async () => ({ wd: new MyWorkingDirectory(...), dispose: ... }),
 * });
 * ```
 *
 * The contract intentionally omits behaviours that are implementation-defined
 * (e.g. exact glob semantics for complex patterns, behaviour on symlinks,
 * concurrent writes against the same path).
 */
export function runWorkingDirectoryContractTests(
  options: RunWorkingDirectoryContractTestsOptions,
): void {
  describe('WorkingDirectory contract', () => {
    let ctx: WorkingDirectoryTestContext;

    beforeEach(async () => {
      ctx = await options.create();
    });

    afterEach(async () => {
      await ctx.dispose?.();
    });

    describe('write + read', () => {
      it('reads back what was written and returns the canonical hash', async () => {
        const expectedHash = hashFileContents({ string: 'hello' });

        const writeResult = await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'hello' },
            condition: ALWAYS,
          }),
          signal,
        );
        expect(writeResult).toEqual({ path: 'foo.txt', hash: expectedHash });

        const readResult = await ctx.wd.read({ path: 'foo.txt' }, signal);
        expect(readResult).toEqual({
          path: 'foo.txt',
          hash: expectedHash,
          contents: { string: 'hello' },
        });
      });

      it('overwrites existing content', async () => {
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'a' },
            condition: ALWAYS,
          }),
          signal,
        );
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'b' },
            condition: ALWAYS,
          }),
          signal,
        );
        const readResult = await ctx.wd.read({ path: 'foo.txt' }, signal);
        expect(textContents(readResult.contents)).toBe('b');
      });

      it('throws FileNotFoundError when reading a missing file', async () => {
        await expect(ctx.wd.read({ path: 'missing.txt' }, signal)).rejects.toBeInstanceOf(
          FileNotFoundError,
        );
      });

      it('writes nested paths', async () => {
        await ctx.wd.write(
          withHash({
            path: 'a/b/c.txt',
            contents: { string: 'nested' },
            condition: ALWAYS,
          }),
          signal,
        );
        const readResult = await ctx.wd.read({ path: 'a/b/c.txt' }, signal);
        expect(textContents(readResult.contents)).toBe('nested');
      });

      it('roundtrips empty content', async () => {
        const written = await ctx.wd.write(
          withHash({
            path: 'empty.txt',
            contents: { string: '' },
            condition: ALWAYS,
          }),
          signal,
        );
        expect(written.hash).toBe(hashFileContents({ string: '' }));
        const readResult = await ctx.wd.read({ path: 'empty.txt' }, signal);
        expect(textContents(readResult.contents)).toBe('');
        expect(readResult.hash).toBe(written.hash);
      });

      it('roundtrips binary content by extension', async () => {
        // Bytes that are not valid UTF-8, so a text round-trip would corrupt.
        const bytes = Uint8Array.from([0x00, 0xff, 0xfe, 0x80, 0x41, 0x9c]);
        const written = await ctx.wd.write(
          withHash({
            path: 'data/chunk.bin',
            contents: { binary: bytes },
            condition: ALWAYS,
          }),
          signal,
        );
        expect(written.hash).toBe(hashFileContents({ binary: bytes }));

        const readResult = await ctx.wd.read({ path: 'data/chunk.bin' }, signal);
        if (!('binary' in readResult.contents)) {
          throw new Error('expected binary contents for a .bin path');
        }
        expect(Array.from(readResult.contents.binary)).toEqual(Array.from(bytes));
        expect(readResult.hash).toBe(written.hash);

        const found = await ctx.wd.find({ patterns: ['data/*'] }, signal);
        expect(found.items.map((item) => item.entry)).toEqual([
          { path: 'data/chunk.bin', hash: written.hash },
        ]);
      });

      it('roundtrips unicode content', async () => {
        const text = 'héllo 世界 🎉';
        await ctx.wd.write(
          withHash({
            path: 'unicode.txt',
            contents: { string: text },
            condition: ALWAYS,
          }),
          signal,
        );
        const readResult = await ctx.wd.read({ path: 'unicode.txt' }, signal);
        expect(textContents(readResult.contents)).toBe(text);
        expect(readResult.hash).toBe(hashFileContents({ string: text }));
      });

      it('throws FileNotFoundError when reading after delete', async () => {
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'x' },
            condition: ALWAYS,
          }),
          signal,
        );
        await ctx.wd.delete({ path: 'foo.txt', condition: ALWAYS }, signal);
        await expect(ctx.wd.read({ path: 'foo.txt' }, signal)).rejects.toBeInstanceOf(
          FileNotFoundError,
        );
      });

      it('writes after a delete return the new value, not the deleted state', async () => {
        // FileStoreClient-backed implementations encode delete as a soft-delete
        // tombstone; the next write must shadow that tombstone so reads see
        // the new content. Hosted FS implementations naturally satisfy this.
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'old' },
            condition: ALWAYS,
          }),
          signal,
        );
        await ctx.wd.delete({ path: 'foo.txt', condition: ALWAYS }, signal);
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'new' },
            condition: ALWAYS,
          }),
          signal,
        );
        const result = await ctx.wd.read({ path: 'foo.txt' }, signal);
        expect(textContents(result.contents)).toBe('new');
        expect((await ctx.wd.exists({ path: 'foo.txt' }, signal)).exists).toBe(true);
      });
    });

    describe('hash determinism', () => {
      it('identical content produces identical hashes across writes', async () => {
        const a = await ctx.wd.write(
          withHash({
            path: 'a.txt',
            contents: { string: 'same' },
            condition: ALWAYS,
          }),
          signal,
        );
        const b = await ctx.wd.write(
          withHash({
            path: 'b.txt',
            contents: { string: 'same' },
            condition: ALWAYS,
          }),
          signal,
        );
        expect(a.hash).toBe(b.hash);
        expect(a.hash).toBe(hashFileContents({ string: 'same' }));
      });

      it('differing content produces differing hashes', async () => {
        const a = await ctx.wd.write(
          withHash({
            path: 'a.txt',
            contents: { string: 'one' },
            condition: ALWAYS,
          }),
          signal,
        );
        const b = await ctx.wd.write(
          withHash({
            path: 'b.txt',
            contents: { string: 'two' },
            condition: ALWAYS,
          }),
          signal,
        );
        expect(a.hash).not.toBe(b.hash);
      });
    });

    describe('exists', () => {
      it('returns true for a written file', async () => {
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'x' },
            condition: ALWAYS,
          }),
          signal,
        );
        expect(await ctx.wd.exists({ path: 'foo.txt' }, signal)).toEqual({
          path: 'foo.txt',
          exists: true,
        });
      });

      it('returns false for a missing file', async () => {
        expect(await ctx.wd.exists({ path: 'missing.txt' }, signal)).toEqual({
          path: 'missing.txt',
          exists: false,
        });
      });
    });

    describe('delete', () => {
      it('removes an existing file', async () => {
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'x' },
            condition: ALWAYS,
          }),
          signal,
        );
        const deleteResult = await ctx.wd.delete({ path: 'foo.txt', condition: ALWAYS }, signal);
        expect(deleteResult).toEqual({ path: 'foo.txt', deleted: true });
        expect((await ctx.wd.exists({ path: 'foo.txt' }, signal)).exists).toBe(false);
      });

      it('completes without error for a missing file with always condition', async () => {
        // `deleted` is impl-defined for missing files: hosted file systems
        // know whether anything was removed; FileStoreClient-backed implementations
        // may choose not to spend a round-trip checking and report `true`
        // unconditionally. The contract only requires that the call succeeds
        // and echoes the path.
        const deleteResult = await ctx.wd.delete(
          { path: 'missing.txt', condition: ALWAYS },
          signal,
        );
        expect(deleteResult.path).toBe('missing.txt');
        expect(typeof deleteResult.deleted).toBe('boolean');
      });
    });

    describe('conditions on write', () => {
      it('ifMatch succeeds when current hash matches', async () => {
        const first = await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'a' },
            condition: ALWAYS,
          }),
          signal,
        );
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'b' },
            condition: { ifMatch: first.hash },
          }),
          signal,
        );
        expect(textContents((await ctx.wd.read({ path: 'foo.txt' }, signal)).contents)).toBe('b');
      });

      it('ifMatch throws StaleContentError when current hash differs', async () => {
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'a' },
            condition: ALWAYS,
          }),
          signal,
        );
        const wrongHash = hashFileContents({ string: 'something else' });
        await expect(
          ctx.wd.write(
            withHash({
              path: 'foo.txt',
              contents: { string: 'b' },
              condition: { ifMatch: wrongHash },
            }),
            signal,
          ),
        ).rejects.toBeInstanceOf(StaleContentError);
      });

      it('ifMatch throws StaleContentError when file is missing', async () => {
        const someHash = hashFileContents({ string: 'a' });
        await expect(
          ctx.wd.write(
            withHash({
              path: 'missing.txt',
              contents: { string: 'b' },
              condition: { ifMatch: someHash },
            }),
            signal,
          ),
        ).rejects.toBeInstanceOf(StaleContentError);
      });

      it('ifAbsent creates a missing file', async () => {
        await ctx.wd.write(
          withHash({
            path: 'fresh.txt',
            contents: { string: 'a' },
            condition: { ifAbsent: {} },
          }),
          signal,
        );
        expect(textContents((await ctx.wd.read({ path: 'fresh.txt' }, signal)).contents)).toBe('a');
      });

      it('ifAbsent throws StaleContentError when live content exists', async () => {
        await ctx.wd.write(
          withHash({ path: 'foo.txt', contents: { string: 'a' }, condition: ALWAYS }),
          signal,
        );
        await expect(
          ctx.wd.write(
            withHash({
              path: 'foo.txt',
              contents: { string: 'b' },
              condition: { ifAbsent: {} },
            }),
            signal,
          ),
        ).rejects.toBeInstanceOf(StaleContentError);
        expect(textContents((await ctx.wd.read({ path: 'foo.txt' }, signal)).contents)).toBe('a');
      });

      it('ifAbsent succeeds again after a delete', async () => {
        await ctx.wd.write(
          withHash({ path: 'foo.txt', contents: { string: 'a' }, condition: ALWAYS }),
          signal,
        );
        await ctx.wd.delete({ path: 'foo.txt', condition: ALWAYS }, signal);
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'b' },
            condition: { ifAbsent: {} },
          }),
          signal,
        );
        expect(textContents((await ctx.wd.read({ path: 'foo.txt' }, signal)).contents)).toBe('b');
      });
    });

    describe('conditions on delete', () => {
      it('ifMatch succeeds when current hash matches', async () => {
        const written = await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'a' },
            condition: ALWAYS,
          }),
          signal,
        );
        const result = await ctx.wd.delete(
          {
            path: 'foo.txt',
            condition: { ifMatch: written.hash },
          },
          signal,
        );
        expect(result).toEqual({ path: 'foo.txt', deleted: true });
      });

      it('ifMatch throws StaleContentError when current hash differs', async () => {
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'a' },
            condition: ALWAYS,
          }),
          signal,
        );
        const wrongHash = hashFileContents({ string: 'else' });
        await expect(
          ctx.wd.delete({ path: 'foo.txt', condition: { ifMatch: wrongHash } }, signal),
        ).rejects.toBeInstanceOf(StaleContentError);
      });
    });

    describe('find', () => {
      it('returns no items on an empty working directory', async () => {
        const result = await ctx.wd.find({}, signal);
        expect(result.items).toEqual([]);
      });

      it('returns no items when patterns match nothing', async () => {
        await ctx.wd.write(
          withHash({
            path: 'a.txt',
            contents: { string: '1' },
            condition: ALWAYS,
          }),
          signal,
        );
        const result = await ctx.wd.find({ patterns: ['**/*.json'] }, signal);
        expect(result.items).toEqual([]);
      });

      describe('with seeded files', () => {
        beforeEach(async () => {
          await ctx.wd.write(
            withHash({
              path: 'a.txt',
              contents: { string: '1' },
              condition: ALWAYS,
            }),
            signal,
          );
          await ctx.wd.write(
            withHash({
              path: 'b.json',
              contents: { string: '2' },
              condition: ALWAYS,
            }),
            signal,
          );
          await ctx.wd.write(
            withHash({
              path: 'sub/c.txt',
              contents: { string: '3' },
              condition: ALWAYS,
            }),
            signal,
          );
        });

        it('returns every file when no patterns are given', async () => {
          const result = await ctx.wd.find({}, signal);
          expect(result.items.map((item) => item.entry.path).sort()).toEqual([
            'a.txt',
            'b.json',
            'sub/c.txt',
          ]);
        });

        it('filters by include pattern', async () => {
          const result = await ctx.wd.find({ patterns: ['**/*.txt'] }, signal);
          expect(result.items.map((item) => item.entry.path).sort()).toEqual([
            'a.txt',
            'sub/c.txt',
          ]);
        });

        it('filters by a rooted subtree pattern', async () => {
          const result = await ctx.wd.find({ patterns: ['sub/**'] }, signal);
          expect(result.items.map((item) => item.entry.path).sort()).toEqual(['sub/c.txt']);
        });

        it('treats "*" as a single segment that does not cross "/"', async () => {
          const rooted = await ctx.wd.find({ patterns: ['*.txt'] }, signal);
          expect(rooted.items.map((item) => item.entry.path).sort()).toEqual(['a.txt']);

          const nested = await ctx.wd.find({ patterns: ['sub/*'] }, signal);
          expect(nested.items.map((item) => item.entry.path).sort()).toEqual(['sub/c.txt']);
        });

        it('matches dot-prefixed files under a wildcard (dot:true)', async () => {
          await ctx.wd.write(
            withHash({
              path: '.config/settings.json',
              contents: { string: '4' },
              condition: ALWAYS,
            }),
            signal,
          );
          const byExtension = await ctx.wd.find({ patterns: ['**/*.json'] }, signal);
          expect(byExtension.items.map((item) => item.entry.path).sort()).toContain(
            '.config/settings.json',
          );
          const everything = await ctx.wd.find({ patterns: ['**/*'] }, signal);
          expect(everything.items.map((item) => item.entry.path)).toContain(
            '.config/settings.json',
          );
        });

        it('honours "!" exclusions', async () => {
          const result = await ctx.wd.find({ patterns: ['**/*', '!sub/**'] }, signal);
          expect(result.items.map((item) => item.entry.path).sort()).toEqual(['a.txt', 'b.json']);
        });

        it('returns hashes that match canonical content hashes', async () => {
          const result = await ctx.wd.find({ patterns: ['a.txt'] }, signal);
          expect(result.items).toEqual([
            { entry: { path: 'a.txt', hash: hashFileContents({ string: '1' }) } },
          ]);
        });

        it('does not return duplicates when overlapping patterns match the same file', async () => {
          const result = await ctx.wd.find({ patterns: ['**/*.txt', 'a.txt'] }, signal);
          const paths = result.items.map((item) => item.entry.path);
          expect(paths.length).toBe(new Set(paths).size);
        });
      });
    });

    describe('search', () => {
      beforeEach(async () => {
        await ctx.wd.write(
          withHash({
            path: 'a.txt',
            contents: { string: 'hello world' },
            condition: ALWAYS,
          }),
          signal,
        );

        await ctx.wd.write(
          withHash({
            path: 'b.txt',
            contents: { string: 'foo bar' },
            condition: ALWAYS,
          }),
          signal,
        );
      });

      it('returns files containing the substring', async () => {
        const result = await ctx.wd.search({ match: 'hello' }, signal);
        expect(result.items.map((item) => item.entry.path)).toEqual(['a.txt']);
      });

      it('returns no items when nothing matches', async () => {
        const result = await ctx.wd.search({ match: 'nothing-here' }, signal);
        expect(result.items).toEqual([]);
      });
    });

    describe('bulk', () => {
      it('dispatches each operation kind and returns successes', async () => {
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'a' },
            condition: ALWAYS,
          }),
          signal,
        );

        const results = await ctx.wd.bulk(
          [
            { read: { path: 'foo.txt' } },
            { exists: { path: 'foo.txt' } },
            {
              write: withHash({
                path: 'bar.txt',
                contents: { string: 'b' },
                condition: ALWAYS,
              }),
            },
            { find: { patterns: ['*.txt'] } },
            { search: { match: 'a' } },
            { delete: { path: 'foo.txt', condition: ALWAYS } },
          ],
          false,
          signal,
        );

        expect(results.map((result) => 'success' in result)).toEqual([
          true,
          true,
          true,
          true,
          true,
          true,
        ]);
      });

      it('surfaces per-operation errors as { error } items', async () => {
        const results = await ctx.wd.bulk(
          [
            { read: { path: 'missing.txt' } },
            {
              write: withHash({
                path: 'ok.txt',
                contents: { string: 'a' },
                condition: ALWAYS,
              }),
            },
          ],
          false,
          signal,
        );

        expect(results).toHaveLength(2);
        expect('error' in results[0]!).toBe(true);
        if ('error' in results[0]!) {
          expect(results[0]!.error).toBeInstanceOf(FileNotFoundError);
        }
        expect('success' in results[1]!).toBe(true);
      });

      it('preserves operation order under mixed success and failure', async () => {
        await ctx.wd.write(
          withHash({
            path: 'foo.txt',
            contents: { string: 'a' },
            condition: ALWAYS,
          }),
          signal,
        );
        const results = await ctx.wd.bulk(
          [
            { read: { path: 'foo.txt' } },
            { read: { path: 'missing.txt' } },
            { exists: { path: 'foo.txt' } },
          ],
          false,
          signal,
        );
        expect(results.map((result) => ('success' in result ? 'ok' : 'err'))).toEqual([
          'ok',
          'err',
          'ok',
        ]);
      });

      it('returns an empty result for an empty operation list', async () => {
        expect(await ctx.wd.bulk([], false, signal)).toEqual([]);
      });

      it('does not let one failed operation abort the rest', async () => {
        const wrongHash = hashFileContents({ string: 'wrong' });
        const results = await ctx.wd.bulk(
          [
            {
              write: withHash({
                path: 'a.txt',
                contents: { string: 'fresh' },
                condition: { ifMatch: wrongHash },
              }),
            },
            {
              write: withHash({
                path: 'b.txt',
                contents: { string: 'fresh' },
                condition: ALWAYS,
              }),
            },
          ],
          false,
          signal,
        );
        expect('error' in results[0]!).toBe(true);
        expect('success' in results[1]!).toBe(true);
        expect((await ctx.wd.exists({ path: 'b.txt' }, signal)).exists).toBe(true);
      });

      it('throws on the first error when throwOnError is true', async () => {
        await expect(
          ctx.wd.bulk([{ read: { path: 'missing.txt' } }], true, signal),
        ).rejects.toBeInstanceOf(FileNotFoundError);
      });

      it('throws an AggregateError when multiple operations fail with throwOnError', async () => {
        await expect(
          ctx.wd.bulk(
            [{ read: { path: 'missing-a.txt' } }, { read: { path: 'missing-b.txt' } }],
            true,
            signal,
          ),
        ).rejects.toBeInstanceOf(AggregateError);
      });

      it('returns only successes (no error items) when throwOnError is true', async () => {
        await ctx.wd.write(
          withHash({
            path: 'ok.txt',
            contents: { string: 'a' },
            condition: ALWAYS,
          }),
          signal,
        );
        const results = await ctx.wd.bulk(
          [{ read: { path: 'ok.txt' } }, { exists: { path: 'ok.txt' } }],
          true,
          signal,
        );
        // The throwOnError: true overload narrows the result to successes only.
        expect(results.every((result) => 'success' in result)).toBe(true);
      });
    });
  });
}
