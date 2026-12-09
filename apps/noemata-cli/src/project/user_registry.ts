import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expandHome } from '@noemata/integration-sdk';
import type { Project } from '@noemata/project-config/project_config.ts';
import { describeError } from '@noemata/std/error.ts';
import { withFileLock } from '@noemata/std/server/file_lock.ts';
import { writeFileIfChanged } from '@noemata/std/server/write_file_if_changed.ts';
import {
  NOEMATA_PROJECT_CONFIG,
  NOEMATA_PROJECTS_CONFIG,
  getProjectAt,
  getProjectsConfig,
  readProjectsConfig,
} from './project_files.ts';
import { InvalidUserRegistryError } from './user_registry_errors.ts';

/** The per-user list of registered `noemata.json` and `noemata.projects.json` files. */
export const USER_REGISTRY_FILE = path.join(os.homedir(), '.noemata', 'registry.json');

/** On-disk shape of the registry file. */
interface UserRegistryDocument {
  /**
   * Paths to `noemata.json` or `noemata.projects.json` files. A path may be
   * absolute, start with `~/`, or be relative to the registry file's directory.
   */
  projects: string[];
}

/** A registry entry as written, paired with the absolute file it names. */
interface UserRegistryEntry {
  raw: string;
  file: string;
}

export interface StaleRegistryEntry {
  /** Absolute path of the registered file, or of a project file a registered manifest lists. */
  file: string;
  problem: string;
}

export interface RegisteredProjects {
  /** Projects deduplicated by directory and sorted by path. */
  projects: Project[];
  stale: StaleRegistryEntry[];
}

/**
 * The file that registers {@link project}: the nearest `noemata.projects.json`
 * that lists the project, otherwise the project's own `noemata.json`.
 */
export async function registryFileFor(project: Project): Promise<string> {
  const manifest = await getProjectsConfig(project.dir);
  if (manifest && manifest.projects.some((entry) => entry.dir === project.dir)) {
    return manifest.manifestFile;
  }
  return path.join(project.dir, NOEMATA_PROJECT_CONFIG);
}

/**
 * Add {@link file} to the registry. Returns `false` when the registry already
 * lists it. Concurrent callers serialize on the registry's lock file.
 */
export async function addToUserRegistry(registryFile: string, file: string): Promise<boolean> {
  const absolute = path.resolve(file);
  return updateEntries(registryFile, (entries) =>
    entries.some((entry) => entry.file === absolute)
      ? null
      : [...entries.map((entry) => entry.raw), absolute],
  );
}

/**
 * Remove every entry naming {@link file}. Returns `false` when the registry
 * does not list it. Concurrent callers serialize on the registry's lock file.
 */
export async function removeFromUserRegistry(registryFile: string, file: string): Promise<boolean> {
  const absolute = path.resolve(file);
  return updateEntries(registryFile, (entries) => {
    const kept = entries.filter((entry) => entry.file !== absolute);
    return kept.length === entries.length ? null : kept.map((entry) => entry.raw);
  });
}

/**
 * Read the registry, apply {@link change}, and write the result while holding
 * `<registryFile>.lock`. {@link change} returns the new raw entries, or `null`
 * to leave the file unchanged. Returns whether the file was written.
 */
async function updateEntries(
  registryFile: string,
  change: (entries: UserRegistryEntry[]) => string[] | null,
): Promise<boolean> {
  await fsp.mkdir(path.dirname(registryFile), { recursive: true });
  return withFileLock(registryFile, async () => {
    const projects = change(await readEntries(registryFile));
    if (projects === null) {
      return false;
    }
    await writeEntries(registryFile, projects);
    return true;
  });
}

/**
 * Load every project the registry lists, directly or through a registered
 * `noemata.projects.json`. Entries that do not resolve to a project are
 * returned as stale.
 */
export async function collectRegisteredProjects(registryFile: string): Promise<RegisteredProjects> {
  const entries = await readEntries(registryFile);
  const expanded = await Promise.all(entries.map((entry) => expandEntry(entry.file)));

  const byDir = new Map<string, Project>();
  const stale: StaleRegistryEntry[] = [];
  for (const result of expanded) {
    for (const project of result.projects) {
      if (!byDir.has(project.dir)) {
        byDir.set(project.dir, project);
      }
    }
    stale.push(...result.stale);
  }

  return {
    projects: [...byDir.values()].sort((a, b) => a.dir.localeCompare(b.dir)),
    stale: stale.sort((a, b) => a.file.localeCompare(b.file)),
  };
}

async function expandEntry(file: string): Promise<RegisteredProjects> {
  switch (path.basename(file)) {
    case NOEMATA_PROJECT_CONFIG: {
      return loadProjectFile(file, null);
    }
    case NOEMATA_PROJECTS_CONFIG: {
      let manifest;
      try {
        manifest = await readProjectsConfig(file);
      } catch (error) {
        return { projects: [], stale: [{ file, problem: describeReadError(error) }] };
      }
      const results = await Promise.all(
        manifest.projects.map((entry) =>
          loadProjectFile(path.join(entry.dir, NOEMATA_PROJECT_CONFIG), file),
        ),
      );
      return {
        projects: results.flatMap((result) => result.projects),
        stale: results.flatMap((result) => result.stale),
      };
    }
    default: {
      return {
        projects: [],
        stale: [
          { file, problem: `not a ${NOEMATA_PROJECT_CONFIG} or ${NOEMATA_PROJECTS_CONFIG} file` },
        ],
      };
    }
  }
}

/** Load the project whose `noemata.json` is {@link file}; {@link manifest} is the manifest that lists it, if any. */
async function loadProjectFile(file: string, manifest: string | null): Promise<RegisteredProjects> {
  try {
    const project = await getProjectAt(path.dirname(file));
    if (project) {
      return { projects: [project], stale: [] };
    }
    const problem =
      manifest === null ? 'file not found' : `listed in ${manifest}, but the file is missing`;
    return { projects: [], stale: [{ file, problem }] };
  } catch (error) {
    return { projects: [], stale: [{ file, problem: describeReadError(error) }] };
  }
}

function describeReadError(error: unknown): string {
  return isNotFound(error) ? 'file not found' : describeError(error);
}

async function readEntries(registryFile: string): Promise<UserRegistryEntry[]> {
  let content: string;
  try {
    content = await fsp.readFile(registryFile, 'utf-8');
  } catch (error) {
    if (isNotFound(error)) {
      return [];
    }
    throw error;
  }

  let document: unknown;
  try {
    document = JSON.parse(content);
  } catch (error) {
    throw new InvalidUserRegistryError(registryFile, 'not valid JSON', { cause: error });
  }
  if (!isRegistryDocument(document)) {
    throw new InvalidUserRegistryError(
      registryFile,
      'expected an object with a "projects" array of file paths',
    );
  }

  const registryDir = path.dirname(registryFile);
  return document.projects.map((raw) => ({ raw, file: resolveEntry(registryDir, raw) }));
}

async function writeEntries(registryFile: string, projects: string[]): Promise<void> {
  const document: UserRegistryDocument = { projects };
  await writeFileIfChanged(registryFile, `${JSON.stringify(document, null, 2)}\n`);
}

function resolveEntry(registryDir: string, raw: string): string {
  return path.resolve(registryDir, expandHome(raw));
}

function isRegistryDocument(value: unknown): value is UserRegistryDocument {
  return (
    typeof value === 'object' &&
    value !== null &&
    'projects' in value &&
    Array.isArray(value.projects) &&
    value.projects.every((entry) => typeof entry === 'string')
  );
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
