import path from 'node:path';
import { gracefulExit } from 'exit-hook';
import { safeJSONParse } from '@noemata/std/safe_json_parse.ts';
import type { Logger } from '@noemata/telemetry/logger';
import {
  DEFAULT_VALIDATE_FRAMES_MODE,
  type ValidateFramesMode,
} from '@noemata/integrations/claude_code/settings.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { readClaudeCodeSettings } from '../init/claude_code_hook/claude_code_settings.ts';
import { resolveProjectIntegrations } from '../init/integration_contributions.ts';
import { VENDORED_PACKAGE } from '../integrations/vendored.ts';
import { IntegrationSettingsError } from '../integrations/settings_errors.ts';
import type { SettingsOwner } from '../integrations/settings.ts';
import { getProject } from '../project/project_files.ts';
import { readStdin } from '../util/read_stdin.ts';
import { defaultTestConfiguration, type TestConfiguration } from '../test/configuration.ts';
import { createProjectCredentialClient } from '../commands/project_credential_client.ts';
import { renderCheckDiagnostics } from '../validate/format_diagnostics.ts';
import { validateAffectedFrames } from '../validate/validate_affected.ts';

/** The subset of a coding-agent PostToolUse payload the hook reads from stdin. */
export interface HookPayload {
  tool_name?: string;
  tool_input?: { file_path?: string; file_paths?: unknown; command?: string };
  cwd?: string;
}

export interface EditHookOptions {
  logger: Logger;
  signal: AbortSignal;
  overrides?: boolean;
  /** Null uses the configured hook mode; a configuration explicitly requests tests. */
  tests: TestConfiguration | null;
}

/** Runs the configured edit checks and returns validation errors to the coding agent. Infrastructure failures do not block editing. */
export async function runEditHook(options: EditHookOptions): Promise<void> {
  try {
    const payload = safeJSONParse(await readStdin().catch(() => '')) as HookPayload | undefined;
    const input = hookFiles(payload);
    const first = input.files[0];
    if (!first) {
      return;
    }
    const project = await getProject(path.dirname(path.resolve(input.cwd, first)));
    if (!project) {
      return;
    }
    const packages = project.config.integrations?.packages ?? {};
    const { enabled } = await resolveProjectIntegrations({
      dir: project.dir,
      config: {
        ...project.config,
        integrations: {
          ...project.config.integrations,
          packages:
            VENDORED_PACKAGE in packages ? { [VENDORED_PACKAGE]: packages[VENDORED_PACKAGE] } : {},
        },
      },
    });
    const claudeCode = enabled.find((integration) => integration.id === 'claude_code');
    const mode = claudeCode
      ? configuredValidateFramesMode(project, claudeCode, options.logger)
      : DEFAULT_VALIDATE_FRAMES_MODE;
    if (mode === 'none' && options.tests === null) {
      return;
    }
    const tests = options.tests ?? (mode === 'online' ? defaultTestConfiguration() : null);
    // Closes the database connections that credential status checks open.
    await using resources = new AsyncDisposableStack();
    const selection = {
      project,
      credentials: createProjectCredentialClient(project, options.logger, resources),
      fileInputs: input.files,
      cwd: input.cwd,
      signal: options.signal,
      overrides: options.overrides,
    };
    const outcome =
      tests === null
        ? await validateAffectedFrames(selection)
        : await (
            await import('../test/test_affected.ts')
          ).testAffectedFrames({ ...selection, ...tests, logger: options.logger });
    if (!('completed' in outcome)) {
      return;
    }
    const { errors, warnings } = renderCheckDiagnostics(outcome.completed, {
      projectDir: project.dir,
      cwd: input.cwd,
    });
    const blocks: string[] = [];
    if (errors.length > 0) {
      blocks.push(
        `Frame checks failed — fix these before finishing:\n${errors.map(bullet).join('\n')}`,
      );
    }
    if (warnings.length > 0) {
      blocks.push(`Frame check warnings:\n${warnings.map(bullet).join('\n')}`);
    }
    if (blocks.length > 0) {
      process.stderr.write(`${blocks.join('\n')}\n`);
    }
    if (errors.length > 0) {
      gracefulExit(2);
    }
  } catch {
    gracefulExit(0);
  }
}

/** Renders a diagnostic block as a bullet, with its further lines indented under the first. */
function bullet(block: string): string {
  return `  • ${block.replace(/\n/g, '\n    ')}`;
}

/**
 * The project's `validate_frames_on_edit` mode. Invalid Claude Code settings
 * are logged and fall back to the default, so the hook still validates rather
 * than passing every edit through while the config is broken.
 */
function configuredValidateFramesMode(
  project: Project,
  claudeCode: SettingsOwner,
  logger: Logger,
): ValidateFramesMode {
  try {
    return (
      readClaudeCodeSettings(project.config.integrations, claudeCode)?.hooks
        ?.validate_frames_on_edit ?? DEFAULT_VALIDATE_FRAMES_MODE
    );
  } catch (error) {
    if (IntegrationSettingsError.is(error)) {
      logger.warn(`${error.message}; validating with the default mode`);
      return DEFAULT_VALIDATE_FRAMES_MODE;
    }
    throw error;
  }
}

/** Extract edited paths from Claude file tools or Codex's `apply_patch` command. */
export function hookFiles(payload: HookPayload | undefined): { files: string[]; cwd: string } {
  const toolInput = payload?.tool_input ?? {};
  const direct = [
    ...(typeof toolInput.file_path === 'string' ? [toolInput.file_path] : []),
    ...(Array.isArray(toolInput.file_paths)
      ? toolInput.file_paths.filter((value): value is string => typeof value === 'string')
      : []),
  ];
  const patch = typeof toolInput.command === 'string' ? patchFilePaths(toolInput.command) : [];
  return { files: [...new Set([...direct, ...patch])], cwd: payload?.cwd ?? process.cwd() };
}

function patchFilePaths(command: string): string[] {
  const paths: string[] = [];
  const header = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
  const move = /^\*\*\* Move to: (.+)$/gm;
  for (const pattern of [header, move]) {
    for (const match of command.matchAll(pattern)) {
      const filePath = match[1]?.trim();
      if (filePath) {
        paths.push(filePath);
      }
    }
  }
  return paths;
}
