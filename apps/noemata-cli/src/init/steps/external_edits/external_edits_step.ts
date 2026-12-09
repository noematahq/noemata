import * as clack from '@clack/prompts';
import omit from 'lodash-es/omit.js';
import type { ProjectIntegrationsConfig } from '@noemata/project-config/integrations/integrations_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import type { PendingEdit } from '../../../collect/contribute/apply_file_edits.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';
import { findExternalFileEdits } from '../../integration_contributions.ts';

/**
 * Ask once whether the integration install may write outside the repository this project
 * lives in — the enabled apps' own config (`~/.claude/settings.json` and
 * friends), pointed at this project's collector — and record the answer as
 * `integrations.external_edits`. Then ask once per package installed from npm
 * that would make such a write, recording each agreement as `trusted: true` on
 * the package's entry under `integrations.packages`.
 *
 * One question for every integration rather than one per file, and persisted:
 * `noemata integration reinstall`, `integration add`/`remove`, and
 * `integration watch` install unattended, so an answer that lived only for the current
 * run would be undone by the next unattended install.
 *
 * Scoped to writes that leave the checkout, which is what the user cannot see
 * in `git status` and cannot undo by deleting the repo. Writes inside it are
 * not governed by this answer: the frame packs always install, and the agent
 * skills follow `integrations.skills`.
 *
 * Runs after the collect step because it asks about the edits the chosen
 * integrations actually contribute — a project whose repository contains the
 * file raises no question, and neither does one whose integrations write
 * nothing outside it.
 */
export async function runExternalEditsStep(
  projectDir: string,
  config: ProjectConfig,
  worktreeName: string | null,
): Promise<ProjectConfig> {
  const integrations = config.integrations;
  if (!integrations) {
    return config;
  }

  const external = await findExternalFileEdits(projectDir, config, worktreeName);
  if (external.length === 0) {
    return config;
  }

  const trustedEdits = external.filter((edit) => edit.trusted);
  const withDecision =
    trustedEdits.length === 0 ? config : await askExternalEdits(config, integrations, trustedEdits);
  if (withDecision.integrations?.external_edits === false) {
    // Nothing leaves the repository, so there is no package to trust either.
    return withDecision;
  }
  return askPackageTrust(
    withDecision,
    external.filter((edit) => !edit.trusted),
  );
}

/** The one question for the integrations Noemata ships, recorded as `external_edits`. */
async function askExternalEdits(
  config: ProjectConfig,
  integrations: ProjectIntegrationsConfig,
  external: PendingEdit[],
): Promise<ProjectConfig> {
  clack.note(
    external
      .map(({ edit, integrationName }) => `${edit.path}\n  ${integrationName}: ${edit.description}`)
      .join('\n'),
    'Written outside this repository',
  );

  const allowed = answerOrExit(
    await clack.confirm({
      message: 'Write these, so those apps send their telemetry here?',
      initialValue: integrations.external_edits !== false,
    }),
  );

  if (!allowed) {
    clack.log.info(
      'Keeping every write inside this repository. Their dashboards still install, but they ' +
        'send no telemetry here until you point them at the collector yourself. Change this ' +
        'with `integrations.external_edits` in noemata.json.',
    );
  }

  return {
    ...config,
    // On is the default, so an allow clears the key rather than writing `true`.
    integrations: allowed
      ? omit(integrations, 'external_edits')
      : { ...integrations, external_edits: false },
  };
}

/**
 * One question per package installed from npm that would write outside the
 * repository, recorded as `trusted: true` on the package's entry under
 * `integrations.packages`. A decline records nothing: the package stays
 * untrusted and its edits are skipped until the user sets it.
 */
async function askPackageTrust(
  config: ProjectConfig,
  untrusted: PendingEdit[],
): Promise<ProjectConfig> {
  const byPackage = new Map<string, PendingEdit[]>();
  for (const edit of untrusted) {
    byPackage.set(edit.packageName, [...(byPackage.get(edit.packageName) ?? []), edit]);
  }
  const trusted: string[] = [];
  for (const [name, edits] of byPackage) {
    clack.note(
      edits.map(({ edit }) => `${edit.path}\n  ${edit.description}`).join('\n'),
      `${edits[0].integrationName} (${name}) would write outside this repository`,
    );
    const allowed = answerOrExit(
      await clack.confirm({
        message: `Trust ${name} to write these files?`,
        initialValue: false,
      }),
    );
    if (allowed) {
      trusted.push(name);
    } else {
      clack.log.info(
        `Skipping ${name}'s writes outside the repository. Set \`integrations.packages["${name}"].trusted\` to true in noemata.json to allow them.`,
      );
    }
  }
  if (trusted.length === 0) {
    return config;
  }
  const packages = { ...config.integrations?.packages };
  for (const name of trusted) {
    packages[name] = { ...packages[name], trusted: true };
  }
  return { ...config, integrations: { ...config.integrations, packages } };
}
