import { type SkillsSelection } from '@noemata/project-config/integrations/skill_host.ts';
import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';

/**
 * The CLI overrides for installing the project's integrations, shared by the
 * commands that install them (`init`, `config`, `compose up` when it configures
 * the project, and `integration reinstall`).
 *
 * Each field is `undefined` when its flag wasn't passed, so the project config
 * value (`integrations.skills` / `external_edits`) takes effect.
 * The flag, when passed, wins. `applyIntegrationEdits` merges them through
 * {@link resolveSkillsSelection} and {@link resolveExternalEdits}.
 */
export interface InstallOptions {
  /**
   * Install integrations' skill packs at the repository root
   * (`.claude/skills/`, `.agents/skills/`, …). `--skills` → `true`,
   * `--no-skills` → `false`, absent → `undefined` (defer to config). This is
   * the only switch for skills: {@link externalEdits} governs writes that leave
   * the repository, which skills never do.
   */
  skills: boolean | undefined;
  /**
   * Apply integration edits to files outside the repository the project lives
   * in, e.g. `~/.claude/settings.json`. `--external-edits` → `true`,
   * `--no-external-edits` → `false`, absent → `undefined` (defer to config).
   */
  externalEdits: boolean | undefined;
}

/**
 * `parseArgs` option definitions for {@link InstallOptions}, spread into the
 * `options` of every command that installs integrations so the flag names and
 * help text never drift between them.
 */
export const INSTALL_FLAG_OPTIONS = {
  skills: {
    type: 'boolean',
    description:
      'Install integrations’ skill packs at the repository root (.claude/skills/, .agents/skills/, …), where coding agents look for them. Use --no-skills to leave them out while still installing everything else. Defaults to the project’s integrations.skills config (every detected host when unset); this flag overrides it. Pin specific hosts (claude/agents/cursor) via that config field, which is the only thing that governs skills — --no-external-edits does not.',
  },
  'external-edits': {
    type: 'boolean',
    description:
      'Apply integration edits to files outside the repository this project lives in, e.g. ~/.claude/settings.json. Use --no-external-edits to keep every write inside the repository (the project directory when it is not in a git tree). Defaults to the project’s integrations.external_edits config (on when unset); this flag overrides it. Does not cover the agent skills, which install inside the repository — use --no-skills for those.',
  },
} satisfies RunOptionsConfig;

/** Resolve {@link InstallOptions} from parsed CLI flag values. */
export function resolveInstallOptions(values: {
  skills?: boolean;
  'external-edits'?: boolean;
}): InstallOptions {
  return {
    skills: values.skills,
    externalEdits: values['external-edits'],
  };
}

/**
 * Resolve the effective skills selection from the CLI override and the project
 * config value: the CLI flag wins when passed (`true`/`false`), otherwise the
 * config value applies, otherwise the default (install to every detected host).
 */
export function resolveSkillsSelection(
  cli: boolean | undefined,
  config: SkillsSelection | undefined,
): SkillsSelection {
  return cli ?? config ?? true;
}

/**
 * Resolve whether edits outside the repository are allowed: the CLI flag wins
 * when passed, otherwise the config value, otherwise the default (`true`).
 */
export function resolveExternalEdits(
  cli: boolean | undefined,
  config: boolean | undefined,
): boolean {
  return cli ?? config ?? true;
}
