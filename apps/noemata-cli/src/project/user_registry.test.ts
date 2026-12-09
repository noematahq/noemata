import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addToUserRegistry,
  collectRegisteredProjects,
  registryFileFor,
  removeFromUserRegistry,
  type RegisteredProjects,
} from './user_registry.ts';
import { InvalidUserRegistryError } from './user_registry_errors.ts';

describe('user registry', () => {
  let root: string;
  let registryFile: string;

  beforeEach(async () => {
    root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'user-registry-')));
    registryFile = path.join(root, 'home', '.noemata', 'registry.json');
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  async function writeProject(dir: string): Promise<string> {
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'noemata.json');
    await fsp.writeFile(file, '{}');
    return file;
  }

  async function writeManifest(dir: string, projectDirs: string[]): Promise<string> {
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'noemata.projects.json');
    await fsp.writeFile(file, JSON.stringify({ projects: projectDirs.map((d) => ({ dir: d })) }));
    return file;
  }

  async function readDocument(): Promise<unknown> {
    return JSON.parse(await fsp.readFile(registryFile, 'utf-8'));
  }

  /** Paths relative to the temp root, so results read the same on every machine. */
  function serialize({ projects, stale }: RegisteredProjects) {
    const rel = (file: string) => path.relative(root, file);
    return {
      projects: projects.map((project) => ({ name: project.name, dir: rel(project.dir) })),
      stale: stale.map(({ file, problem }) => ({ file: rel(file), problem })),
    };
  }

  it('adds a file once, creating the registry directory', async () => {
    const file = await writeProject(path.join(root, 'a'));

    expect(await addToUserRegistry(registryFile, file)).toBe(true);
    expect(await addToUserRegistry(registryFile, file)).toBe(false);

    expect(await readDocument()).toEqual({ projects: [file] });
  });

  it('removes a file and keeps the spelling of the other entries', async () => {
    const a = await writeProject(path.join(root, 'a'));
    await fsp.mkdir(path.dirname(registryFile), { recursive: true });
    await fsp.writeFile(registryFile, JSON.stringify({ projects: ['../../a/noemata.json', a] }));
    const b = await writeProject(path.join(root, 'b'));
    await addToUserRegistry(registryFile, b);

    expect(await removeFromUserRegistry(registryFile, a)).toBe(true);
    expect(await removeFromUserRegistry(registryFile, a)).toBe(false);

    expect(await readDocument()).toEqual({ projects: [b] });
  });

  it('keeps every entry when additions and removals run concurrently', async () => {
    const files = await Promise.all(
      Array.from({ length: 10 }, (_, index) => writeProject(path.join(root, `p${index}`))),
    );

    await Promise.all(files.map((file) => addToUserRegistry(registryFile, file)));
    await Promise.all(files.slice(0, 5).map((file) => removeFromUserRegistry(registryFile, file)));

    expect(await readDocument()).toEqual({ projects: expect.arrayContaining(files.slice(5)) });
    expect(((await readDocument()) as { projects: string[] }).projects).toHaveLength(5);
    await expect(fsp.readdir(path.dirname(registryFile))).resolves.toEqual(['registry.json']);
  });

  it('treats a missing registry as empty', async () => {
    expect(await removeFromUserRegistry(registryFile, path.join(root, 'noemata.json'))).toBe(false);
    expect(serialize(await collectRegisteredProjects(registryFile))).toEqual({
      projects: [],
      stale: [],
    });
  });

  it('rejects a registry of the wrong shape', async () => {
    await fsp.mkdir(path.dirname(registryFile), { recursive: true });
    await fsp.writeFile(registryFile, JSON.stringify({ projects: [1] }));

    await expect(collectRegisteredProjects(registryFile)).rejects.toBeInstanceOf(
      InvalidUserRegistryError,
    );
  });

  it('expands project files and manifests, deduplicating by directory', async () => {
    const solo = await writeProject(path.join(root, 'solo'));
    await writeProject(path.join(root, 'repo', 'api'));
    await writeProject(path.join(root, 'repo', 'web'));
    const manifest = await writeManifest(path.join(root, 'repo'), ['./api', './web', './gone']);
    const web = path.join(root, 'repo', 'web', 'noemata.json');
    for (const file of [solo, manifest, web, path.join(root, 'missing', 'noemata.json')]) {
      await addToUserRegistry(registryFile, file);
    }
    await addToUserRegistry(registryFile, path.join(root, 'notes.txt'));

    expect(serialize(await collectRegisteredProjects(registryFile))).toEqual({
      projects: [
        { name: 'api', dir: 'repo/api' },
        { name: 'web', dir: 'repo/web' },
        { name: 'solo', dir: 'solo' },
      ],
      stale: [
        { file: 'missing/noemata.json', problem: 'file not found' },
        { file: 'notes.txt', problem: 'not a noemata.json or noemata.projects.json file' },
        {
          file: 'repo/gone/noemata.json',
          problem: `listed in ${manifest}, but the file is missing`,
        },
      ],
    });
  });

  it('registers a project through the manifest that lists it', async () => {
    await writeProject(path.join(root, 'repo', 'api'));
    const manifest = await writeManifest(path.join(root, 'repo'), ['./api']);
    const solo = await writeProject(path.join(root, 'solo'));

    const listed = {
      name: 'api',
      dir: path.join(root, 'repo', 'api'),
      config: {},
      local: {},
      worktreeName: null,
    };
    const unlisted = {
      name: 'solo',
      dir: path.join(root, 'solo'),
      config: {},
      local: {},
      worktreeName: null,
    };

    expect(await registryFileFor(listed)).toBe(manifest);
    expect(await registryFileFor(unlisted)).toBe(solo);
  });
});
