import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isMachineLocalPath } from '../../shared/file_store/machine_local_path.ts';
import { SymbolicLinkPathError, UnservedPathError } from '../../shared/file_system/file_errors.ts';
import { withHash } from '../../shared/file_system/file_hash.ts';
import { runWorkingDirectoryContractTests } from '../../shared/working_directory/working_directory_test_suite.ts';
import { HostWorkingDirectory } from './host_working_directory.ts';

runWorkingDirectoryContractTests({
  create: async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'host-wd-'));
    return {
      wd: new HostWorkingDirectory({ cwd }),
      dispose: async () => {
        await fs.rm(cwd, { recursive: true, force: true });
      },
    };
  },
});

describe('HostWorkingDirectory with hidden paths', () => {
  /** The lifetime of the test process; nothing aborts it. */
  const signal = new AbortController().signal;
  let cwd: string;
  let wd: HostWorkingDirectory;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'host-wd-hidden-'));
    await fs.mkdir(path.join(cwd, '.data', 'tls'), { recursive: true });
    await fs.mkdir(path.join(cwd, 'pages'), { recursive: true });
    await Promise.all([
      fs.writeFile(path.join(cwd, '.env'), 'NOEMATA_ENCRYPTION_SERVER_KEY=secret'),
      fs.writeFile(path.join(cwd, 'pages', '.env.production'), 'NOEMATA_CH_PASSWORD=secret'),
      fs.writeFile(path.join(cwd, '.data', 'tls', 'key.pem'), 'secret'),
      fs.writeFile(path.join(cwd, 'pages', 'home.md'), 'secret'),
    ]);
    wd = new HostWorkingDirectory({ cwd, hidden: isMachineLocalPath });
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it.each([
    '.env',
    'pages/.env.production',
    '.data/tls/key.pem',
    'pages/../.env',
    '.DATA/tls/key.pem',
  ])('refuses to read, test, or write %s', async (hidden) => {
    await expect(wd.read({ path: hidden }, signal)).rejects.toSatisfy(UnservedPathError.is);
    await expect(wd.exists({ path: hidden }, signal)).rejects.toSatisfy(UnservedPathError.is);
    await expect(
      wd.write(
        withHash({ path: hidden, contents: { string: 'x' }, condition: { always: {} } }),
        signal,
      ),
    ).rejects.toSatisfy(UnservedPathError.is);
  });

  it('leaves hidden paths out of find and search', async () => {
    const found = await wd.find({ patterns: ['**/*'] }, signal);
    expect(found.items.map((item) => item.entry.path)).toEqual(['pages/home.md']);
    const searched = await wd.search({ match: 'secret' }, signal);
    expect(searched.items.map((item) => item.entry.path)).toEqual(['pages/home.md']);
  });
});

describe('HostWorkingDirectory with symbolic links', () => {
  /** The lifetime of the test process; nothing aborts it. */
  const signal = new AbortController().signal;
  let root: string;
  let outside: string;
  let wd: HostWorkingDirectory;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'host-wd-links-'));
    const cwd = path.join(root, 'workspace');
    outside = path.join(root, 'outside');
    await Promise.all([
      fs.mkdir(path.join(cwd, 'pages'), { recursive: true }),
      fs.mkdir(path.join(outside, 'keys'), { recursive: true }),
    ]);
    await Promise.all([
      fs.writeFile(path.join(cwd, 'pages', 'home.md'), 'secret'),
      fs.writeFile(path.join(outside, 'note.md'), 'secret'),
      fs.writeFile(path.join(outside, 'keys', 'key.md'), 'secret'),
    ]);
    await Promise.all([
      fs.symlink(path.join(outside, 'note.md'), path.join(cwd, 'note.md')),
      fs.symlink(path.join(outside, 'keys'), path.join(cwd, 'keys')),
      fs.symlink(path.join(cwd, 'pages'), path.join(cwd, 'alias')),
    ]);
    wd = new HostWorkingDirectory({ cwd });
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it.each(['note.md', 'keys/key.md', 'keys/new.md', 'alias/home.md'])(
    'rejects reads, existence checks, writes, and deletes through %s',
    async (linked) => {
      await expect(wd.read({ path: linked }, signal)).rejects.toSatisfy(SymbolicLinkPathError.is);
      await expect(wd.exists({ path: linked }, signal)).rejects.toSatisfy(SymbolicLinkPathError.is);
      await expect(
        wd.write(
          withHash({ path: linked, contents: { string: 'x' }, condition: { always: {} } }),
          signal,
        ),
      ).rejects.toSatisfy(SymbolicLinkPathError.is);
      await expect(
        wd.delete({ path: linked, condition: { always: {} } }, signal),
      ).rejects.toSatisfy(SymbolicLinkPathError.is);
      expect(await fs.readdir(path.join(outside, 'keys'))).toEqual(['key.md']);
      expect(await fs.readFile(path.join(outside, 'note.md'), 'utf-8')).toBe('secret');
    },
  );

  it('omits linked files and directories from find and search', async () => {
    const found = await Promise.all(
      [['**/*'], ['keys/**'], ['note.md']].map((patterns) => wd.find({ patterns }, signal)),
    );
    expect(found.map((result) => result.items.map((item) => item.entry.path))).toEqual([
      ['pages/home.md'],
      [],
      [],
    ]);
    const searched = await wd.search({ match: 'secret' }, signal);
    expect(searched.items.map((item) => item.entry.path)).toEqual(['pages/home.md']);
  });
});
