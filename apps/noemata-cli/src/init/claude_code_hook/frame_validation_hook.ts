import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_VALIDATE_FRAMES_MODE,
  type ValidateFramesMode,
} from '@noemata/integrations/claude_code/settings.ts';
import { isJSONObject, mergeJSONSettings, which } from '@noemata/integration-sdk';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { SettingsOwner } from '../../integrations/settings.ts';
import { findGitRoot, runGit } from '../../project/find_git_root.ts';
import { getProjectsConfig } from '../../project/project_files.ts';
import { SELF_ENTRY } from '../../self_entry.ts';
import { noemataPackageEntry } from '../../project/noemata_package_entry.ts';
import { toPosix } from '../pack_io.ts';
import { readClaudeCodeSettings } from './claude_code_settings.ts';

/** Matcher for the file-editing tools whose output we re-validate. */
const HOOK_MATCHER = 'Edit|Write|MultiEdit';

/**
 * Stable substring identifying our PostToolUse hook among the user's own, so
 * the integration install updates or removes only its own entry. Every install writes a
 * command ending in `validate --hook`, whatever the resolved `noemata`
 * invocation is.
 */
export const FRAME_VALIDATION_HOOK_MARKER = 'validate --hook';

/**
 * The invocation for a CLI entry inside the settings root, addressed relative to
 * `$CLAUDE_PROJECT_DIR` (which Claude Code sets to the root it loaded the
 * settings from) so the command stays portable in a committed
 * `.claude/settings.json` and resolves per checkout — a git worktree validates
 * against its own tree rather than a sibling's. `undefined` when
 * {@link selfEntry} is elsewhere.
 *
 * Whether such an entry may be named at all is {@link resolveNoemataInvocation}'s
 * call; this is only the address.
 */
export function inTreeInvocation(settingsDir: string, selfEntry: string): string | undefined {
  const relative = path.relative(settingsDir, selfEntry);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    return undefined;
  }
  return `node "$CLAUDE_PROJECT_DIR/${toPosix(relative)}"`;
}

/** Whether the settings root's repo tracks {@link entry}, so every clone has it. */
async function isTracked(settingsDir: string, entry: string): Promise<boolean> {
  try {
    await runGit(['ls-files', '--error-unmatch', entry], settingsDir);
    return true;
  } catch {
    return false;
  }
}

/** Whether two paths reach the same file, following symlinks. */
async function isSameFile(a: string, b: string): Promise<boolean> {
  try {
    const [left, right] = await Promise.all([fs.realpath(a), fs.realpath(b)]);
    return left === right;
  } catch {
    return false;
  }
}

/**
 * The invocation for `noemata` installed as the settings root's own dependency,
 * when that is the CLI now running.
 *
 * Addressed by the stable `node_modules/noemata` path rather than
 * {@link SELF_ENTRY}, which may be a version-pinned store path or a
 * platform-specific `.bin` shim — the same file, hence the real-path comparison,
 * but neither fit to write down.
 */
async function installedPackageInvocation(settingsDir: string): Promise<string | undefined> {
  const entry = await noemataPackageEntry(path.join(settingsDir, 'node_modules', 'noemata'));
  if (entry === undefined) {
    return undefined;
  }
  return (await isSameFile(entry, SELF_ENTRY)) ? inTreeInvocation(settingsDir, entry) : undefined;
}

/**
 * How to invoke the `noemata` CLI from a hook command, in preference order:
 *
 * 1. The running CLI, when the settings root tracks its entrypoint — a checkout.
 * 2. The running CLI, when it is the root's own `node_modules/noemata`.
 * 3. The bare `noemata` on `PATH` — the published install, portable.
 * 4. `node "<entrypoint>"` — resolves on this machine alone; a last resort.
 *
 * (1) and (2) pin the CLI to the tree because a `PATH` install is a different
 * build whose block schema drifts, rejecting blocks added since it was installed
 * and accepting ones since removed. Each names a path into a typically-committed
 * file, so both are restricted to a path an `install` or `clone` reproduces —
 * never one that merely *sits* in the root, like a build artifact.
 *
 * Every `up` re-resolves, so this self-heals.
 */
export async function resolveNoemataInvocation(settingsDir: string): Promise<string> {
  const inTree = inTreeInvocation(settingsDir, SELF_ENTRY);
  if (inTree !== undefined && (await isTracked(settingsDir, SELF_ENTRY))) {
    return inTree;
  }
  const installed = await installedPackageInvocation(settingsDir);
  if (installed !== undefined) {
    return installed;
  }
  const onPath = await which('noemata');
  return onPath ? 'noemata' : `node "${SELF_ENTRY}"`;
}

/** The full hook command for a resolved `noemata` invocation. */
export function frameValidationHookCommand(invocation: string): string {
  return `${invocation} ${FRAME_VALIDATION_HOOK_MARKER}`;
}

/**
 * Pick the root directory whose `.claude/settings.json` receives the hook, in
 * order of preference: the git repo root, else the `noemata.projects.json`
 * manifest directory, else the project directory. This is where Claude Code
 * resolves settings from, so the hook is loaded even when the Noemata project is
 * a subdir of the repo/workspace.
 */
export function pickSettingsRoot(roots: {
  gitRoot?: string | null;
  manifestDir?: string | null;
  projectDir: string;
}): string {
  return roots.gitRoot ?? roots.manifestDir ?? roots.projectDir;
}

/** The frame-validation mode a project's `noemata.json` requests, if any. */
function projectValidateFramesMode(
  project: Project,
  claudeCode: SettingsOwner,
): ValidateFramesMode | undefined {
  const settings = readClaudeCodeSettings(project.config.integrations, claudeCode);
  if (settings === undefined) {
    return undefined;
  }
  return settings.hooks?.validate_frames_on_edit ?? DEFAULT_VALIDATE_FRAMES_MODE;
}

/**
 * Whether a project opts into the frame-validation hook: it has the Claude Code
 * integration installed and its mode is not `none`. A project without the
 * integration doesn't want it — the default mode never applies.
 *
 * The hook lives in one shared root `settings.json`, so the integration install keeps it while
 * *any* project in the repo wants it (see {@link resolveHookSettingsDir}).
 */
export function projectWantsFrameValidationHook(
  project: Project,
  claudeCode: SettingsOwner,
): boolean {
  const mode = projectValidateFramesMode(project, claudeCode);
  return mode !== undefined && mode !== 'none';
}

/**
 * Resolve the directory whose `.claude/settings.json` the hook is written to
 * (see {@link pickSettingsRoot}). When this differs from the project directory
 * it is *outside* the project, so `--no-external-edits` skips the write — only
 * the git-root / manifest lookups it takes to get there run.
 */
export async function resolveHookSettingsDir(projectDir: string): Promise<string> {
  const gitRoot = await findGitRoot(projectDir);
  const manifestDir = gitRoot ? null : (await getProjectsConfig(projectDir))?.manifestDir;
  return pickSettingsRoot({ gitRoot, manifestDir, projectDir });
}

/** Whether a PostToolUse entry is one of ours (carries the hook marker command). */
function isOurEntry(entry: unknown): boolean {
  if (!isJSONObject(entry) || !Array.isArray(entry.hooks)) {
    return false;
  }
  return entry.hooks.some(
    (hook) =>
      isJSONObject(hook) &&
      typeof hook.command === 'string' &&
      hook.command.includes(FRAME_VALIDATION_HOOK_MARKER),
  );
}

function ourEntry(command: string): Record<string, unknown> {
  return { matcher: HOOK_MATCHER, hooks: [{ type: 'command', command }] };
}

/**
 * Merge or remove the frame-validation PostToolUse hook in a Claude Code
 * `settings.json`, preserving every other setting and the user's own hooks.
 * Returns the new file content, or `null` for a no-op — nothing to remove, the
 * file doesn't exist and there's nothing to install, or (via
 * {@link mergeJSONSettings}) the existing file isn't valid JSON so it is left
 * untouched rather than clobbered.
 *
 * Idempotent: our previous entry (if any) is dropped first, so re-running never
 * duplicates it and a changed `command` (e.g. bare `noemata` → `node …`) is
 * rewritten in place.
 */
export function computeFrameValidationHook(
  current: string | null,
  options: { install: boolean; command: string },
): string | null {
  return mergeJSONSettings(current, (base) => {
    const hooks = isJSONObject(base.hooks) ? base.hooks : {};
    const postToolUse = Array.isArray(hooks.PostToolUse) ? hooks.PostToolUse : [];
    const hadOurs = postToolUse.some(isOurEntry);

    if (!options.install && !hadOurs) {
      return null;
    }

    const others = postToolUse.filter((entry) => !isOurEntry(entry));
    const nextPostToolUse = options.install ? [...others, ourEntry(options.command)] : others;

    const nextHooks: Record<string, unknown> = { ...hooks };
    if (nextPostToolUse.length > 0) {
      nextHooks.PostToolUse = nextPostToolUse;
    } else {
      delete nextHooks.PostToolUse;
    }

    const desired: Record<string, unknown> = { ...base };
    if (Object.keys(nextHooks).length > 0) {
      desired.hooks = nextHooks;
    } else {
      delete desired.hooks;
    }

    return desired;
  });
}
