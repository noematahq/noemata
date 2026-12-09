import path from 'node:path';
import * as clack from '@clack/prompts';
import {
  DEFAULT_VALIDATE_FRAMES_MODE,
  type ValidateFramesMode,
} from '@noemata/integrations/claude_code/settings.ts';
import type { FileEdit } from '@noemata/integration-sdk';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { SettingsOwner } from '../../integrations/settings.ts';
import { IntegrationSettingsError } from '../../integrations/settings_errors.ts';
import { collectProjects } from '../../project/collect_projects.ts';
import { readClaudeCodeSettings } from './claude_code_settings.ts';
import {
  computeFrameValidationHook,
  frameValidationHookCommand,
  projectWantsFrameValidationHook,
  resolveHookSettingsDir,
  resolveNoemataInvocation,
} from './frame_validation_hook.ts';

/**
 * The edit that installs or removes the per-edit frame-validation hook in the
 * root `.claude/settings.json`: the git repo root, else the
 * `noemata.projects.json` manifest dir, else the project dir (see
 * `resolveHookSettingsDir`), which is where Claude Code resolves settings
 * from. When that root is outside the project the edit is external, so
 * `--no-external-edits` skips it. The hook is merged alongside the user's own.
 *
 * The hook is shared by every project in the repo, so the decision aggregates:
 * it stays while any project wants it, and `none` removes it only once no
 * project does. The current project uses its in-memory settings; siblings load
 * from disk and count only when they list Claude Code themselves. The command
 * carries no mode flag: the CLI reads the mode from the edited file's project
 * at run time.
 */
export async function frameValidationHookEdit(
  project: Project,
  claudeCode: SettingsOwner,
): Promise<FileEdit> {
  const settings = readClaudeCodeSettings(project.config.integrations, claudeCode) ?? {};
  const currentMode: ValidateFramesMode =
    settings.hooks?.validate_frames_on_edit ?? DEFAULT_VALIDATE_FRAMES_MODE;
  const [{ projects }, settingsDir] = await Promise.all([
    collectProjects(project.dir),
    resolveHookSettingsDir(project.dir),
  ]);
  const invocation = await resolveNoemataInvocation(settingsDir);
  const install =
    currentMode !== 'none' ||
    projects.some(
      (listing) =>
        listing.project.dir !== project.dir &&
        siblingWantsFrameValidationHook(listing.project, claudeCode),
    );
  const command = frameValidationHookCommand(invocation);
  return {
    path: path.join(settingsDir, '.claude', 'settings.json'),
    description: install
      ? 'Install the Noemata frame-validation hook for Claude Code'
      : 'Remove the Noemata frame-validation hook',
    compute: (current) => computeFrameValidationHook(current, { install, command }),
  };
}

/**
 * {@link projectWantsFrameValidationHook} for a sibling project, whose config
 * this install does not own: invalid Claude Code settings there are reported
 * with the project's directory and count as not wanting the hook, so they do
 * not stop the current project's install.
 */
function siblingWantsFrameValidationHook(sibling: Project, claudeCode: SettingsOwner): boolean {
  try {
    return projectWantsFrameValidationHook(sibling, claudeCode);
  } catch (error) {
    if (IntegrationSettingsError.is(error)) {
      clack.log.warn(`Ignoring ${sibling.dir} for the frame-validation hook: ${error.message}.`);
      return false;
    }
    throw error;
  }
}
