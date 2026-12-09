import * as clack from '@clack/prompts';
import omit from 'lodash-es/omit.js';
import type { ProjectIntegrationsConfig } from '@noemata/project-config/integrations/integrations_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { isOutsideRoot } from '../../../project/is_outside_root.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';
import { planSkillsInstall, toSkillHostFilter } from '../../install_skills.ts';
import { resolveSkillsSelection } from '../../install_options.ts';

/**
 * Ask whether to install Noemata's agent skills, recording a decline as
 * `integrations.skills: false`.
 *
 * Only asked when they would land above the project directory, which is the
 * case the user can't predict from where they ran `noemata init`: the skills
 * anchor at the repository root — where Claude Code and Cursor look — so one
 * set serves every project in the repo. When the project *is* that root they
 * install alongside the frame packs, into the directory the user pointed at,
 * and need no question of their own.
 *
 * The answer is persisted rather than per-run because `noemata integration
 * reinstall`, `integration add`/`remove`, and `integration watch` install
 * unattended. It is deliberately *not*
 * `external_edits`: the skills stay inside the repository, so declining a
 * write to `~/.claude/settings.json` says nothing about wanting them.
 */
export async function runSkillsStep(
  projectDir: string,
  config: ProjectConfig,
): Promise<ProjectConfig> {
  const integrations = config.integrations;
  if (!integrations) {
    return config;
  }

  // `false` still plans against every detected host: accepting clears the key,
  // and the note has to name what that would then write.
  const selection = resolveSkillsSelection(undefined, integrations.skills);
  const { root, destinations } = await planSkillsInstall(projectDir, toSkillHostFilter(selection));
  if (destinations.length === 0 || !isOutsideRoot(projectDir, root)) {
    return config;
  }

  clack.note(
    destinations.map((destination) => `${destination.skillsDir}/noemata-*`).join('\n'),
    'Agent skills, installed at the repository root',
  );

  const wanted = answerOrExit(
    await clack.confirm({
      message: 'Install these, so coding agents here know how to drive Noemata?',
      initialValue: selection !== false,
    }),
  );

  const withSkills = (skills: ProjectIntegrationsConfig): ProjectConfig => ({
    ...config,
    integrations: skills,
  });

  if (!wanted) {
    clack.log.info(
      'Skipping the agent skills. Change this with `integrations.skills` in ' +
        'noemata.json, which also pins them to specific hosts (claude/agents/cursor).',
    );
    return withSkills({ ...integrations, skills: false });
  }

  // An accept clears a previous decline, and nothing else: a host pin already
  // means yes, only to fewer hosts.
  return integrations.skills === false ? withSkills(omit(integrations, 'skills')) : config;
}
