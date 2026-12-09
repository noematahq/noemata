import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeFileIfChanged } from './write_file_if_changed.ts';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function createFile(content: string): { filePath: string; fixedMtime: Date } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'noemata-write-if-changed-'));
  roots.push(root);
  const filePath = path.join(root, 'output.txt');
  fs.writeFileSync(filePath, content);
  const fixedMtime = new Date('2024-01-01T00:00:00.000Z');
  fs.utimesSync(filePath, fixedMtime, fixedMtime);
  return { filePath, fixedMtime };
}

describe('writeFileIfChanged', () => {
  it('preserves mtime when the asynchronous output already matches', async () => {
    const { filePath, fixedMtime } = createFile('same');

    await expect(writeFileIfChanged(filePath, 'same')).resolves.toBe(false);
    expect(fs.statSync(filePath).mtimeMs).toBe(fixedMtime.getTime());
  });

  it('writes changed asynchronous output', async () => {
    const { filePath, fixedMtime } = createFile('before');

    await expect(writeFileIfChanged(filePath, 'after')).resolves.toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe('after');
    expect(fs.statSync(filePath).mtimeMs).toBeGreaterThan(fixedMtime.getTime());
  });

  it('replaces a hardlink without changing the linked source', async () => {
    const { filePath } = createFile('before');
    const linkedPath = path.join(path.dirname(filePath), 'linked.txt');
    fs.chmodSync(filePath, 0o640);
    fs.linkSync(filePath, linkedPath);

    await expect(writeFileIfChanged(linkedPath, 'after')).resolves.toBe(true);

    expect({
      source: fs.readFileSync(filePath, 'utf8'),
      target: fs.readFileSync(linkedPath, 'utf8'),
      targetMode: fs.statSync(linkedPath).mode & 0o777,
      sharesInode: fs.statSync(filePath).ino === fs.statSync(linkedPath).ino,
    }).toEqual({ source: 'before', target: 'after', targetMode: 0o640, sharesInode: false });
  });

  // 0o666 survives only when the replacement is chmod'ed: passing the mode to
  // `open` lets the process umask (022 by default) strip it down to 0o644.
  it.skipIf(process.platform === 'win32')(
    'keeps permissions the process umask would have stripped',
    async () => {
      const { filePath } = createFile('before');
      fs.chmodSync(filePath, 0o666);

      await expect(writeFileIfChanged(filePath, 'after')).resolves.toBe(true);
      expect(fs.statSync(filePath).mode & 0o777).toBe(0o666);
    },
  );
});
