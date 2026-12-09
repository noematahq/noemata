import * as clack from '@clack/prompts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { projectAgents } from '../../detect_agents.ts';
import {
  describeConfigChanges,
  describeLocalAgentsChange,
  diffConfig,
} from '../../summarize_changes.ts';

/**
 * Show a per-section diff of what the wizard collected vs. what's currently on
 * disk, and report whether there is anything to write.
 *
 * It asks nothing, despite sitting where a confirmation would: the wizard's
 * questions *are* the decision — the last one answered is the commit point —
 * and this only shows what those answers add up to before they are written.
 * Ctrl-C at any question is how you back out, and it writes nothing.
 *
 * The decision comes from the structural diff, never from how many lines the
 * summary managed to produce — a setting the user chose has to be written even
 * if no section knows how to phrase it. `accountChange` is the line for a
 * ClickHouse account that the wizard will write to `.env`, which the config
 * diff does not cover. Changes to this machine's agents are also written to
 * `noemata.local.json` and get a summary line.
 */
export async function runSummaryStep(
  previous: Project,
  next: Project,
  accountChange: string | null,
): Promise<boolean> {
  const changes = diffConfig(previous.config, next.config);
  const agentsChange = describeLocalAgentsChange(
    { before: previous.local.agents, after: next.local.agents },
    { before: projectAgents(previous), after: projectAgents(next) },
  );

  if (changes.length === 0 && accountChange === null && agentsChange === null) {
    clack.log.info('No changes — nothing to write.');
    return false;
  }

  clack.note(
    [
      ...describeConfigChanges(changes, previous.config, next.config),
      ...(agentsChange === null ? [] : [agentsChange]),
      ...(accountChange === null ? [] : [accountChange]),
    ].join('\n'),
    'Changes',
  );

  return true;
}
