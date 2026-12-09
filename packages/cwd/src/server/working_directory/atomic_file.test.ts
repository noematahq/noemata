import { chmod, stat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { withHash } from '../../shared/file_system/file_hash.ts';
import { StaleContentError } from '../../shared/file_system/file_errors.ts';
import { HostWorkingDirectory } from './host_working_directory.ts';

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

let root: string;
let first: HostWorkingDirectory;
let second: HostWorkingDirectory;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'atomic-files-'));
  first = new HostWorkingDirectory({ cwd: root });
  second = new HostWorkingDirectory({ cwd: root });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const file = (string: string) => withHash({ path: 'head.json', contents: { string } });

it('admits one creator and one replacement across directory objects in the same process', async () => {
  for (const expected of [null, file('initial').hash]) {
    const results = await Promise.allSettled(
      [first, second].map((wd) =>
        wd.write(
          {
            ...file(expected === null ? 'initial' : 'updated'),
            condition: expected === null ? { ifAbsent: {} } : { ifMatch: expected },
          },
          signal,
        ),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.reason).toBeInstanceOf(StaleContentError);
  }
  expect((await second.read({ path: 'head.json' }, signal)).contents).toEqual({
    string: 'updated',
  });
});

it('rejects stale content and retains the complete winning file', async () => {
  await first.write({ ...file('initial'), condition: { ifAbsent: {} } }, signal);
  await first.write({ ...file('updated'), condition: { ifMatch: file('initial').hash } }, signal);
  await expect(
    second.write({ ...file('stale'), condition: { ifMatch: file('initial').hash } }, signal),
  ).rejects.toBeInstanceOf(StaleContentError);
  expect(await second.read({ path: 'head.json' }, signal)).toEqual(file('updated'));
});

it('keeps complete contents visible while replacing a file', async () => {
  const old = 'a'.repeat(100000);
  const next = 'b'.repeat(100000);
  await first.write({ ...file(old), condition: { always: {} } }, signal);
  const [reads] = await Promise.all([
    Promise.all(Array.from({ length: 20 }, () => second.read({ path: 'head.json' }, signal))),
    first.write({ ...file(next), condition: { always: {} } }, signal),
  ]);
  expect(
    reads.every((read) => 'string' in read.contents && [old, next].includes(read.contents.string)),
  ).toBe(true);
  expect((await first.find({}, signal)).items.map((item) => item.entry.path)).toEqual([
    'head.json',
  ]);
});

it('retains restricted file permissions during replacement', async () => {
  await first.write({ ...file('initial'), condition: { always: {} } }, signal);
  await chmod(join(root, 'head.json'), 0o600);
  await second.write({ ...file('updated'), condition: { ifMatch: file('initial').hash } }, signal);
  expect((await stat(join(root, 'head.json'))).mode & 0o777).toBe(0o600);
});

it('uses explicit file permissions for creation and replacement', async () => {
  const privateFiles = new HostWorkingDirectory({ cwd: root, fileMode: 0o600 });
  await privateFiles.write({ ...file('private'), condition: { ifAbsent: {} } }, signal);
  expect((await stat(join(root, 'head.json'))).mode & 0o777).toBe(0o600);
  await chmod(join(root, 'head.json'), 0o644);
  await privateFiles.write({ ...file('updated'), condition: { always: {} } }, signal);
  expect((await stat(join(root, 'head.json'))).mode & 0o777).toBe(0o600);
});
