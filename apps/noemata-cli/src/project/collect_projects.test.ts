import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectProjects } from './collect_projects.ts';

describe('collectProjects', () => {
  let root: string;

  beforeEach(async () => {
    root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'collect-projects-')));
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  async function writeProject(dir: string, config: object = {}): Promise<void> {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'noemata.json'), JSON.stringify(config));
  }

  async function writeManifest(dirs: string[]): Promise<void> {
    await fsp.writeFile(
      path.join(root, 'noemata.projects.json'),
      JSON.stringify({ projects: dirs.map((dir) => ({ dir })) }),
    );
  }

  it('lists every project in the manifest, sorted by path', async () => {
    await writeProject(path.join(root, 'b'));
    await writeProject(path.join(root, 'a'));
    await writeManifest(['./b', './a']);

    const { projects, stale } = await collectProjects(root);

    expect(projects.map((p) => p.project.name)).toEqual(['a', 'b']);
    expect(stale).toEqual([]);
  });

  it('flags manifest entries whose project no longer exists as stale', async () => {
    await writeProject(path.join(root, 'a'));
    await writeManifest(['./a', './gone']);

    const { projects, stale } = await collectProjects(root);

    expect(projects.map((p) => p.project.name)).toEqual(['a']);
    expect(stale).toEqual([path.join(root, 'gone')]);
  });

  it('includes the current project even when no manifest exists', async () => {
    await writeProject(path.join(root, 'solo'));

    const { projects } = await collectProjects(path.join(root, 'solo'));

    expect(projects).toHaveLength(1);
    expect(projects[0].project.name).toBe('solo');
    expect(projects[0].isCurrent).toBe(true);
  });

  it('deduplicates the current project against its manifest entry', async () => {
    await writeProject(path.join(root, 'a'));
    await writeManifest(['./a']);

    const { projects } = await collectProjects(path.join(root, 'a'));

    expect(projects).toHaveLength(1);
    expect(projects[0].isCurrent).toBe(true);
  });

  it('marks only the current project, not its siblings', async () => {
    await writeProject(path.join(root, 'a'));
    await writeProject(path.join(root, 'b'));
    await writeManifest(['./a', './b']);

    const { projects } = await collectProjects(path.join(root, 'b'));

    const current = projects.filter((p) => p.isCurrent).map((p) => p.project.name);
    expect(current).toEqual(['b']);
  });

  it('returns nothing when there is no project or manifest', async () => {
    const empty = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'empty-')));
    try {
      const { projects, stale } = await collectProjects(empty);
      expect(projects).toEqual([]);
      expect(stale).toEqual([]);
    } finally {
      await fsp.rm(empty, { recursive: true, force: true });
    }
  });
});
