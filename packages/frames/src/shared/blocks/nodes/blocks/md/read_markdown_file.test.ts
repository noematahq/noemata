import { firstValueFrom, lastValueFrom, Subject, take, toArray } from 'rxjs';
import { expect, test } from 'vitest';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import { type FrameResolver } from '../../../../db/frame_resolver.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { readMarkdownFile } from './read_markdown_file.ts';

function resolverWith(read: (path: string) => string | Uint8Array): {
  resolver: FrameResolver;
  changes: Subject<ReadonlySet<string>>;
  reads: string[];
} {
  const changes = new Subject<ReadonlySet<string>>();
  const reads: string[] = [];
  const resolver: FrameResolver = {
    ...frameRuntimeResolver(createMockFrameRuntime()),
    fileChanges$: changes,
    readFile: async (path) => {
      reads.push(path);
      const contents = read(path);
      return typeof contents === 'string' ? { string: contents } : { binary: contents };
    },
  };
  return { resolver, changes, reads };
}

test('reads the file again when its contents change, and not for other files', async () => {
  let text = '# First';
  const { resolver, changes, reads } = resolverWith(() => text);
  const texts = firstValueFrom(
    readMarkdownFile(
      { frameResolver: resolver, rootFrame: undefined },
      '@frames/docs/guide.md',
    ).pipe(take(2), toArray()),
  );
  await Promise.resolve();
  changes.next(new Set(['@frames/docs/other.md']));
  text = '# Second';
  changes.next(new Set(['@frames/docs/guide.md', '@frames/docs/other.md']));

  expect(await texts).toEqual(['# First', '# Second']);
  expect(reads).toEqual(['@frames/docs/guide.md', '@frames/docs/guide.md']);
});

test('completes after one read when the resolver reports no changes', async () => {
  const resolver = {
    ...frameRuntimeResolver(createMockFrameRuntime()),
    readFile: async () => ({ string: '# Fixed' }),
  };
  const texts = await lastValueFrom(
    readMarkdownFile({ frameResolver: resolver, rootFrame: undefined }, '@frames/a.md').pipe(
      toArray(),
    ),
  );
  expect(texts).toEqual(['# Fixed']);
});

test('rejects a path outside the workspace', () => {
  const { resolver, reads } = resolverWith(() => '');
  expect(() =>
    readMarkdownFile({ frameResolver: resolver, rootFrame: undefined }, 'guide.md'),
  ).toThrow('@block/md: file "guide.md" is not a workspace path');
  expect(reads).toEqual([]);
});

test('rejects a local file under a shared render root', () => {
  const { resolver } = resolverWith(() => '');
  const root = { route: null, pageId: 'dash', local: false };
  expect(() =>
    readMarkdownFile({ frameResolver: resolver, rootFrame: root }, '@frames/dash/.local/guide.md'),
  ).toThrow(
    expect.objectContaining({
      name: 'MarkdownFileError',
      cause: expect.objectContaining({ name: 'LocalDependencyError' }),
    }),
  );
});

test('rejects a binary file and wraps read failures with the path', async () => {
  const binary = resolverWith(() => new Uint8Array([0]));
  await expect(
    firstValueFrom(
      readMarkdownFile({ frameResolver: binary.resolver, rootFrame: undefined }, '@frames/a.md'),
    ),
  ).rejects.toThrow('@block/md: file "@frames/a.md" is binary');

  const cause = new Error('missing');
  const failing: FrameResolver = {
    ...frameRuntimeResolver(createMockFrameRuntime()),
    readFile: () => Promise.reject(cause),
  };
  await expect(
    firstValueFrom(
      readMarkdownFile({ frameResolver: failing, rootFrame: undefined }, '@frames/a.md'),
    ),
  ).rejects.toMatchObject({ message: '@block/md: cannot read file "@frames/a.md"', cause });
});
