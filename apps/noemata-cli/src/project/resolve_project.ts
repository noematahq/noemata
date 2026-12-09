import fsp from 'node:fs/promises';
import path from 'node:path';
import * as clack from '@clack/prompts';
import uniqBy from 'lodash-es/uniqBy.js';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { getWorktreeNameForPath } from '@noemata/workspace/worktree.ts';
import { answerOrExit, CANCELLED_EXIT_CODE } from '../util/answer_or_exit.ts';
import { introWelcome } from '../util/intro_welcome.ts';
import { findGitRoot } from './find_git_root.ts';
import type { ResolvedProjectsConfig } from './project_files.ts';
import {
  getProject,
  getProjectAt,
  getProjectsConfig,
  NOEMATA_PROJECTS_CONFIG,
  updateProject,
  writeProjectsConfig,
} from './project_files.ts';

export interface FindProjectOptions {
  /** Where to start searching from (typically the process cwd). */
  cwd: string;
  interactive: boolean;
  /**
   * Project directory passed via `--project <dir>`. When set, both the ancestor
   * search and the create-here prompt anchor on this directory instead of
   * {@link cwd}.
   */
  projectDir?: string;
}

export interface SetupProjectOptions extends FindProjectOptions {
  /**
   * Init mode (`noemata init`): the project at the target directory
   * ({@link FindProjectOptions.projectDir} ?? {@link FindProjectOptions.cwd}),
   * adopted when one exists there and proposed otherwise. Never adopts an
   * ancestor project, so `init` in a subdirectory creates a nested one.
   */
  init?: boolean;
  /**
   * `--yes`: accept the default location unattended. When no project is found
   * (and none is adopted), propose one at the target directory instead of
   * prompting or erroring. Unlike {@link init} it still adopts an existing
   * project rather than failing.
   */
  yes?: boolean;
}

/** A project to act on, and — when it is new — how to bring it into existence. */
export interface ResolvedProject {
  project: Project;
  /**
   * Materialize the project: its directory, its `noemata.json`, and its entry
   * in the projects manifest. `null` when it already exists on disk.
   *
   * Separate from resolution because resolution *asks*. Where a new project
   * should live is a question, and the setup wizard that follows is a dozen
   * more — every one of them cancellable. Writing at the moment the location is
   * chosen would leave an empty `noemata.json`, and a manifest entry pointing
   * at it, behind every abandoned setup: a directory permanently "a project",
   * which the next `up` then adopts without asking. Callers hold this until
   * they are about to write the config it will carry.
   */
  create: (() => Promise<void>) | null;
}

/**
 * The project a command should act on. Only finds one — the nearest ancestor,
 * the sole registered one, or whichever the user picks — and never brings one
 * into being; a command that sets projects up calls
 * {@link resolveProjectForSetup} instead.
 *
 * The split is structural on purpose: as one function taking a flag, a
 * read-only command inherits the creating behaviour by omission — which is how
 * a `noemata compose status` ends up writing a `noemata.json` into whatever directory
 * it was run from.
 */
export async function resolveProject(options: FindProjectOptions): Promise<Project> {
  const startDir = options.projectDir ?? options.cwd;
  const projectsConfig = await getProjectsConfig(startDir);

  const existing = await findExistingProject(startDir, projectsConfig, Boolean(options.projectDir));
  if (existing) {
    return existing;
  }

  // Picking among registered projects reads; it never writes, so it is offered
  // whether or not this command may create one.
  if (options.interactive && !options.projectDir && projectsConfig) {
    introWelcome();
    const selected = await promptSelect(startDir, projectsConfig);
    if (selected) {
      return selected;
    }
  }

  reportNoProject(options.projectDir);
}

/**
 * The project `up`, `init` and `config` should configure — adopted when one is
 * already there, otherwise proposed at a location this asks for.
 *
 * Nothing is written: see {@link ResolvedProject.create}.
 */
export async function resolveProjectForSetup(
  options: SetupProjectOptions,
): Promise<ResolvedProject> {
  const startDir = options.projectDir ?? options.cwd;
  // Independent lookups — a manifest search up the tree and a `git rev-parse`.
  const [projectsConfig, gitRoot] = await Promise.all([
    getProjectsConfig(startDir),
    findGitRoot(startDir),
  ]);

  /** Where a manifest entry for a new project at `dir` would be recorded. */
  const manifestDirFor = (dir: string): string => projectsConfig?.manifestDir ?? gitRoot ?? dir;

  // Init mode adopts the project at the target directory and never an
  // ancestor one, so it runs before any search. A target that holds no project
  // is proposed: interactively at a location it asks for (pre-filled with the
  // target), non-interactively at the target as-is.
  if (options.init) {
    const adopted = await getProjectAt(path.resolve(startDir));
    if (adopted) {
      return { project: adopted, create: null };
    }
    if (options.interactive) {
      introWelcome();
    }
    const targetDir = options.interactive
      ? await promptProjectDir('Where should the new project live?', path.resolve(startDir))
      : path.resolve(startDir);
    if (targetDir === null) {
      throw new GracefulExitError(CANCELLED_EXIT_CODE);
    }
    const chosen = await getProjectAt(targetDir);
    return chosen
      ? { project: chosen, create: null }
      : proposeProject(targetDir, projectsConfig, manifestDirFor(targetDir));
  }

  const existing = await findExistingProject(startDir, projectsConfig, Boolean(options.projectDir));
  if (existing) {
    return { project: existing, create: null };
  }

  // `--yes` accepts the default location: nothing to adopt above, so propose a
  // fresh project at the target rather than prompting or erroring.
  if (options.yes) {
    const targetDir = path.resolve(startDir);
    return proposeProject(targetDir, projectsConfig, manifestDirFor(targetDir));
  }

  if (options.interactive) {
    if (!options.projectDir && projectsConfig) {
      // Open the welcome box first so it precedes the prompt (the wizard's own
      // first-run intro then becomes a no-op).
      introWelcome();
      const selected = await promptSelect(startDir, projectsConfig);
      if (selected) {
        return { project: selected, create: null };
      }
    }
    introWelcome();
    const manifestDir = manifestDirFor(startDir);
    const dir = await promptProjectDir(
      'No project found. Where should the new project live?',
      path.resolve(manifestDir, startDir),
    );
    if (dir === null) {
      throw new GracefulExitError(CANCELLED_EXIT_CODE);
    }
    return proposeProject(dir, projectsConfig, manifestDir);
  }

  reportNoProject(options.projectDir);
}

/** The project whose `noemata.json` sits in `dir` itself, or `null`; an ancestor's does not count. */
/** Report that there is no project here, and exit non-zero. */
function reportNoProject(projectDir: string | undefined): never {
  clack.log.error(
    projectDir
      ? `No Noemata project found at ${projectDir}.`
      : 'No Noemata project found here. Run `noemata init` to create one.',
  );
  throw new GracefulExitError(1);
}

/**
 * The project a command adopts without prompting, scaffolding or reporting: the
 * nearest ancestor project, else the sole registered one when the search wasn't
 * anchored by an explicit `--project`. Returns `null` when neither applies.
 *
 * Split out of {@link resolveProject} so callers that need the *same* project it
 * would pick — but before the command runs, and without its side effects — share
 * the rule rather than restate it.
 */
export async function findExistingProject(
  startDir: string,
  projectsConfig: ResolvedProjectsConfig | null,
  isExplicitProject: boolean,
): Promise<Project | null> {
  const existing = await getProject(startDir);
  if (existing) {
    return existing;
  }
  if (!isExplicitProject && projectsConfig && projectsConfig.projects.length === 1) {
    return await getProject(projectsConfig.projects[0].dir);
  }
  return null;
}

/**
 * Describe a new project at {@link dir} without touching the filesystem,
 * pairing it with the write that would materialize it.
 */
function proposeProject(
  dir: string,
  projectsConfig: ResolvedProjectsConfig | null,
  manifestDir: string,
): ResolvedProject {
  // `dir` may not exist yet; `manifestDir` is in the same checkout.
  const project: Project = {
    name: path.basename(dir),
    dir,
    config: {},
    local: {},
    worktreeName: getWorktreeNameForPath(manifestDir),
  };
  return {
    project,
    create: async () => {
      await scaffoldProject(project);
      await registerProjectInManifest(project, projectsConfig, manifestDir);
    },
  };
}

/**
 * Record a newly-created project in the projects manifest. Anchors at the
 * existing manifest's directory if there is one, otherwise at the git root;
 * a no-op for a single-project setup where the manifest dir is the project
 * itself (no manifest needed).
 */
async function registerProjectInManifest(
  project: Project,
  projectsConfig: ResolvedProjectsConfig | null,
  manifestDir: string,
): Promise<void> {
  if (manifestDir === project.dir) {
    return;
  }
  const manifestFile =
    projectsConfig?.manifestFile ?? path.join(manifestDir, NOEMATA_PROJECTS_CONFIG);
  const projects = uniqBy(
    [...(projectsConfig?.projects ?? []), { dir: project.dir }],
    (entry) => entry.dir,
  );
  await writeProjectsConfig(manifestFile, projects);
}

/**
 * Materialize an empty project on disk: ensure the directory exists and write a
 * default `noemata.json`. Its config is written again a moment later with what
 * setup chose — this leaves the "exists but unconfigured" state on disk in
 * between, which is the one `isUnconfigured` and `up`'s first-run path are
 * built around.
 */
async function scaffoldProject(project: Project): Promise<void> {
  const stat = await fsp.stat(project.dir).catch(() => undefined);
  if (stat && !stat.isDirectory()) {
    throw new Error(`Path ${project.dir} exists, but is not a directory`);
  }

  await fsp.mkdir(project.dir, { recursive: true });
  await updateProject(project);
}

/**
 * A project just returned by {@link resolveProjectForSetup} is "unconfigured"
 * when none of the wizard-managed sections (`db`, `collect`, `app`)
 * has been set. Used by commands like `noemata compose up` to decide whether
 * to run the wizard before continuing.
 */
export function isUnconfigured(project: Project): boolean {
  const { db, collect, app } = project.config;
  return !db && !collect && !app;
}

/**
 * Prompt for a project directory. Submitting an empty value accepts
 * {@link defaultDir} (the current working directory in the common case); any
 * other value is resolved against the cwd, so a bare name nests under it and an
 * absolute path is taken verbatim. Returns the resolved absolute path, or
 * `null` if the user cancels. Shared by the "no project found" create-here flow
 * and init mode.
 */
async function promptProjectDir(message: string, defaultDir: string): Promise<string | null> {
  const resolved = path.resolve(defaultDir);
  const input = await clack.text({
    message,
    placeholder: `Leave empty for ${resolved}`,
  });
  if (clack.isCancel(input)) {
    return null;
  }
  const trimmed = input.trim();
  return trimmed ? path.resolve(trimmed) : resolved;
}

async function promptSelect(
  cwd: string,
  projectsConfig: ResolvedProjectsConfig,
): Promise<Project | null> {
  if (projectsConfig.projects.length === 1) {
    return await getProject(projectsConfig.projects[0].dir);
  }

  if (projectsConfig.projects.length === 0) {
    return null;
  }

  const options = projectsConfig.projects.map((entry) => ({
    value: entry.dir,
    label: path.relative(cwd, entry.dir) || '.',
  }));

  // Cancelling aborts, rather than falling through to "no project found" (which
  // would misreport) or to the create-here prompt (which is not what Ctrl-C
  // asks for). A `null` return stays reserved for a manifest entry that no
  // longer resolves.
  const selected = answerOrExit(
    await clack.select({
      message: `Select a project`,
      options,
      maxItems: 1,
    }),
  );

  return await getProject(selected);
}
