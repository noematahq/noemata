import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { parseProjectConfig } from '@noemata/project-config/parse_project_config.ts';
import type { ProjectLocalConfig } from '@noemata/project-config/local/project_local_config.ts';
import { parseProjectLocalConfig } from '@noemata/project-config/local/parse_project_local_config.ts';
import { applyProjectLocalConfig } from '@noemata/project-config/local/apply_project_local_config.ts';
import { getWorktreeNameForPath } from '@noemata/workspace/worktree.ts';
import { ensureInstanceIdentity } from './instance_identity.ts';
import { findAncestor } from './find_ancestor.ts';

export const NOEMATA_PROJECTS_CONFIG = 'noemata.projects.json';

export const NOEMATA_PROJECT_CONFIG = 'noemata.json';

/** Settings for one machine, beside `noemata.json` and ignored by Git. */
export const NOEMATA_PROJECT_LOCAL_CONFIG = 'noemata.local.json';

/**
 * `$schema` reference written into `noemata.json`, pointing at the generated
 * project schema. `noemata.json` always sits at the project root and the schema
 * at `.data/schemas/project.json`, so the relative path is fixed. Kept as
 * a literal (rather than derived from `getProjectPaths`) to avoid a `project_paths`
 * ↔ `project_files` import cycle; `project_files.test.ts` guards it against the
 * actual schema path.
 */
export const PROJECT_CONFIG_SCHEMA_REF = './.data/schemas/project.json';

/** `$schema` reference written into `noemata.local.json`. */
export const PROJECT_LOCAL_CONFIG_SCHEMA_REF = './.data/schemas/project.local.json';

/** On-disk shape of `noemata.projects.json`. Paths are relative to the manifest's directory. */
interface ProjectsConfig {
  projects: ProjectsConfigEntry[];
}

interface ProjectsConfigEntry {
  /**
   * Project directory, stored as a path relative to the directory of
   * `noemata.projects.json` (e.g. `./projects/my-project`). Resolved
   * to an absolute path by {@link getProjectsConfig} before being
   * surfaced to callers.
   */
  dir: string;
}

/**
 * In-memory view of `noemata.projects.json`: every path is absolute
 * so consumers don't have to know where the manifest lives.
 */
export interface ResolvedProjectsConfig {
  /** Absolute path to `noemata.projects.json`. */
  manifestFile: string;
  /** Absolute path to the directory containing the manifest. */
  manifestDir: string;
  projects: ResolvedProjectsEntry[];
}

export interface ResolvedProjectsEntry {
  /** Absolute path to the project directory. */
  dir: string;
}

/**
 * Walk up from {@link startCwd} looking for `noemata.projects.json`.
 * Resolves project entries from manifest-relative to absolute before
 * returning.
 */
export async function getProjectsConfig(startCwd: string): Promise<ResolvedProjectsConfig | null> {
  const manifestDir = await findAncestor(startCwd, NOEMATA_PROJECTS_CONFIG);
  if (!manifestDir) {
    return null;
  }

  return readProjectsConfig(path.join(manifestDir, NOEMATA_PROJECTS_CONFIG));
}

/** Read the `noemata.projects.json` at {@link manifestFile}, resolving entries to absolute paths. */
export async function readProjectsConfig(manifestFile: string): Promise<ResolvedProjectsConfig> {
  const manifestDir = path.dirname(manifestFile);
  const raw = JSON.parse(await fs.readFile(manifestFile, 'utf-8')) as ProjectsConfig;

  return {
    manifestFile,
    manifestDir,
    projects: raw.projects.map((entry) => ({
      dir: path.resolve(manifestDir, entry.dir),
    })),
  };
}

/**
 * Persist {@link projects} to {@link manifestFile}, storing each
 * project directory as a path relative to the manifest's directory.
 */
export async function writeProjectsConfig(
  manifestFile: string,
  projects: readonly ResolvedProjectsEntry[],
): Promise<void> {
  const manifestDir = path.dirname(manifestFile);
  const onDisk: ProjectsConfig = {
    projects: projects.map(({ dir }) => ({
      dir: toRelativeForStorage(manifestDir, dir),
    })),
  };
  await fs.writeFile(manifestFile, `${JSON.stringify(onDisk, null, 2)}\n`, 'utf-8');
}

/**
 * Remove the project rooted at {@link projectDir} from the manifest
 * discoverable from {@link searchCwd}. Returns the absolute path of
 * the manifest that was updated, or `null` when the project wasn't
 * registered (idempotent).
 */
export async function unlinkProjectFromRegistry(
  searchCwd: string,
  projectDir: string,
): Promise<string | null> {
  const found = await getProjectsConfig(searchCwd);
  if (!found) {
    return null;
  }
  const filtered = found.projects.filter((p) => p.dir !== projectDir);
  if (filtered.length === found.projects.length) {
    return null;
  }
  await writeProjectsConfig(found.manifestFile, filtered);
  return found.manifestFile;
}

/**
 * Walk up from {@link startCwd} looking for `noemata.json`. Returns
 * the project with an absolute {@link Project.dir}, or `null` when
 * no `noemata.json` is found in the ancestry.
 */
export async function getProject(startCwd: string): Promise<Project | null> {
  const dir = await findAncestor(startCwd, NOEMATA_PROJECT_CONFIG);
  if (!dir) {
    return null;
  }

  const file = path.join(dir, NOEMATA_PROJECT_CONFIG);
  const [content, local] = await Promise.all([
    fs.readFile(file, 'utf-8'),
    readProjectLocalConfig(dir),
  ]);
  const config = parseProjectConfig(content, file);
  // Reject local settings that are invalid over `noemata.json` here, where every command loads the project.
  applyProjectLocalConfig(config, local, path.join(dir, NOEMATA_PROJECT_LOCAL_CONFIG));

  return {
    name: path.basename(dir),
    dir,
    config,
    local,
    worktreeName: getWorktreeNameForPath(dir),
  };
}

/** Reads `<dir>/noemata.local.json`; a project without the file has an empty local config. */
export async function readProjectLocalConfig(dir: string): Promise<ProjectLocalConfig> {
  const file = path.join(dir, NOEMATA_PROJECT_LOCAL_CONFIG);
  const content = await fs.readFile(file, 'utf-8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  });
  return content === null ? {} : parseProjectLocalConfig(content, file);
}

/**
 * Load the project rooted exactly at `dir`. Unlike {@link getProject}, which
 * walks up to the nearest ancestor `noemata.json`, this returns `null` when
 * `dir` itself is not a project root.
 */
export async function getProjectAt(dir: string): Promise<Project | null> {
  return existsSync(path.join(dir, NOEMATA_PROJECT_CONFIG)) ? getProject(dir) : null;
}

/**
 * Write the project's `noemata.json` to `<project.dir>/noemata.json`, stamping a
 * `$schema` reference (first key) so editors validate it against the generated
 * project schema. Any `$schema` already on the in-memory config is replaced.
 */
export async function updateProject(project: Project): Promise<void> {
  await ensureInstanceIdentity(project.dir);
  const file = path.join(project.dir, NOEMATA_PROJECT_CONFIG);
  const { $schema: _omit, ...config } = project.config;
  const document: ProjectConfig = { $schema: PROJECT_CONFIG_SCHEMA_REF, ...config };
  await fs.writeFile(file, `${JSON.stringify(document, null, 2)}\n`, 'utf-8');
}

/**
 * Write the project's local config to `<project.dir>/noemata.local.json`,
 * stamping a `$schema` reference as {@link updateProject} does.
 */
export async function updateProjectLocal(project: Project): Promise<void> {
  const file = path.join(project.dir, NOEMATA_PROJECT_LOCAL_CONFIG);
  const { $schema: _omit, ...local } = project.local;
  const document: ProjectLocalConfig = { $schema: PROJECT_LOCAL_CONFIG_SCHEMA_REF, ...local };
  await fs.writeFile(file, `${JSON.stringify(document, null, 2)}\n`, 'utf-8');
}

/**
 * Format an absolute directory as a path relative to {@link from},
 * always prefixing `./` for downward / same-tree references so it
 * reads unambiguously in JSON (`./projects/foo` rather than just
 * `projects/foo`). Upward references keep their `../` prefix.
 */
function toRelativeForStorage(from: string, absoluteTarget: string): string {
  const relative = path.relative(from, absoluteTarget);
  if (relative === '') {
    return '.';
  }
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return relative;
  }
  return `./${relative}`;
}
