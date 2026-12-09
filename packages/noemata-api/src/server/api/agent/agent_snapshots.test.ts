import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentSnapshots } from './agent_snapshots.ts';

describe('AgentSnapshots', () => {
  let projectDir: string;
  let snapshots: AgentSnapshots;
  const { signal } = new AbortController();

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'agent-snapshots-'));
    snapshots = new AgentSnapshots(projectDir);
    await mkdir(join(projectDir, '@frames/services'), { recursive: true });
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
  });

  const write = (path: string, text: string) => writeFile(join(projectDir, path), text);

  it('reports added, modified, and deleted files between two snapshots', async () => {
    const paths = ['notes.md', '@frames/services/index.frame.json', 'removed.sql', 'new file.md'];
    await Promise.all([
      write('notes.md', 'same\n'),
      write('@frames/services/index.frame.json', '{ "title": "Services" }\n'),
      write('removed.sql', 'SELECT 1\n'),
      write('outside.md', 'not a listed path\n'),
    ]);
    // `new file.md` does not exist yet and is left out of the first snapshot.
    const before = await snapshots.snapshot(paths, signal);

    await Promise.all([
      write('@frames/services/index.frame.json', '{ "title": "All services" }\n'),
      write('new file.md', 'added\n'),
      write('outside.md', 'changed\n'),
      rm(join(projectDir, 'removed.sql')),
    ]);
    const after = await snapshots.snapshot(paths, signal);

    expect(await snapshots.changes(before, after, signal)).toEqual([
      { path: '@frames/services/index.frame.json', kind: 'modified' },
      { path: 'new file.md', kind: 'added' },
      { path: 'removed.sql', kind: 'deleted' },
    ]);
    expect(await snapshots.changes(before, before, signal)).toEqual([]);
    expect({
      modified: await snapshots.readVersions(
        before,
        after,
        '@frames/services/index.frame.json',
        signal,
      ),
      added: await snapshots.readVersions(before, after, 'new file.md', signal),
      deleted: await snapshots.readVersions(before, after, 'removed.sql', signal),
    }).toEqual({
      modified: { before: '{ "title": "Services" }\n', after: '{ "title": "All services" }\n' },
      added: { before: null, after: 'added\n' },
      deleted: { before: 'SELECT 1\n', after: null },
    });
  });

  it('returns the same tree for the same files from concurrent snapshots', async () => {
    await write('notes.md', 'text\n');

    const trees = await Promise.all([
      snapshots.snapshot(['notes.md'], signal),
      snapshots.snapshot(['notes.md'], signal),
    ]);

    expect(trees[0]).toMatch(/^[0-9a-f]{40,64}$/);
    expect(trees[1]).toBe(trees[0]);
  });
});
