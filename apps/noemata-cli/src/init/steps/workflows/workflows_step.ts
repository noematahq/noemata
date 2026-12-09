import { confirm, log, select } from '@clack/prompts';
import type { WorkflowSelection } from '@noemata/app-config/config/app/workflows_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';

/** Returns configured `workflows.enabled`, or its setup default. Disk drafts under `fs.remote` default to `false`; other projects default to `true`. */
export function defaultWorkflowsEnabled(config: ProjectConfig): boolean {
  const { fs } = config;
  const checkout = fs !== undefined && 'remote' in fs && fs.remote.disk === true;
  return config.workflows?.enabled ?? !checkout;
}

/**
 * Returns the selection setup writes for an `fs.remote` project. Disk drafts
 * get `local` unless the project selected `non_local`. Store drafts preserve
 * only `non_local`; setup omits unsupported selections.
 */
export function remoteWorkflowSelection(config: ProjectConfig): { selection?: WorkflowSelection } {
  const { fs, workflows } = config;
  const previous = workflows?.selection;
  if (previous === 'non_local') {
    return { selection: previous };
  }
  const checkout = fs !== undefined && 'remote' in fs && fs.remote.disk === true;
  return checkout ? { selection: 'local' } : {};
}

/**
 * Prompts for scheduling and, under `fs.local`, workflow selection. Under
 * `fs.remote`, setup writes the selection without prompting. Individual
 * workflows retain their configured enablement.
 */
export async function runWorkflowsStep(config: ProjectConfig): Promise<ProjectConfig> {
  const fs = config.fs ?? {};
  const enabled = answerOrExit(
    await confirm({
      message:
        'Enable workflow scheduling on this instance? This runs enabled rules from installed packs.',
      initialValue: defaultWorkflowsEnabled(config),
    }),
  );
  const { selection: previous, ...workflows } = config.workflows ?? {};
  if ('remote' in fs) {
    const kept = remoteWorkflowSelection(config);
    if (enabled) {
      log.info(
        kept.selection === 'local'
          ? 'fs.remote with a disk draft runs the workflows in your `.local` folders only.'
          : 'fs.remote runs the published workflows only.',
      );
    }
    return { ...config, workflows: { ...workflows, ...kept, enabled } };
  }
  if (!enabled) {
    return {
      ...config,
      workflows: {
        ...workflows,
        ...(previous === undefined ? {} : { selection: previous }),
        enabled,
      },
    };
  }
  const selection = answerOrExit(
    await select<WorkflowSelection>({
      message: 'Which workflows should this instance run?',
      options: [
        {
          value: 'all',
          label: 'Both',
          hint: 'the published workflows and the ones in your `.local` folders',
        },
        { value: 'non_local', label: 'Production', hint: 'the published workflows only' },
        { value: 'local', label: 'Personal', hint: 'the workflows in your `.local` folders only' },
      ],
      initialValue: previous ?? 'all',
    }),
  );
  return { ...config, workflows: { ...workflows, enabled, selection } };
}
