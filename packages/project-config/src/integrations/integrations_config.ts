import { ts } from '@noemata/tinyschema';
import { type SkillHost } from './skill_host.ts';

/**
 * One integration's entry under `installed`. Its shape is the integration's
 * own settings schema, which the CLI validates the entry against; the
 * project schema only requires an object here so an unknown or newly added
 * integration parses.
 */
type IntegrationSettingsEntry = Record<string, unknown>;

export type ProjectInstalledIntegrationsConfig = Record<string, IntegrationSettingsEntry>;

const integrationSettingsEntrySchema = ts.exact<IntegrationSettingsEntry>()(
  ts.object({}, { additionalProperties: true }),
);

const projectInstalledIntegrationsConfigSchema = ts.exact<ProjectInstalledIntegrationsConfig>()(
  ts.def(
    'ProjectInstalledIntegrationsConfig',
    ts.object({}, { additionalProperties: integrationSettingsEntrySchema }),
  ),
);

interface ProjectPackageConfig {
  /**
   * Whether the package may write outside the repository the project lives in.
   * Off by default: such a package's edits to files outside the repository are
   * skipped until this is `true`; the wizard sets it when the user agrees to
   * the files the package proposes. {@link ProjectIntegrationsConfig.external_edits}
   * still applies on top.
   */
  trusted?: boolean;
}

/** The npm packages that contribute integrations, by package name. */
type ProjectPackagesConfig = Record<string, ProjectPackageConfig>;

const projectPackageConfigSchema = ts.exact<ProjectPackageConfig>()(
  ts.object({ trusted: ts.boolean() }, { additionalProperties: false }),
);

const projectPackagesConfigSchema = ts.exact<ProjectPackagesConfig>()(
  ts.def(
    'ProjectPackagesConfig',
    ts.object({}, { additionalProperties: projectPackageConfigSchema }),
  ),
);

export interface ProjectIntegrationsConfig {
  /**
   * The npm packages installed into the project that contribute integrations,
   * resolved from the project's `node_modules`. The integrations Noemata ships
   * need no entry. A package listed here is loaded; {@link installed} says
   * which of its integrations are enabled.
   */
  packages?: ProjectPackagesConfig;
  /**
   * The integrations installed for this project, keyed by integration id. An
   * entry holds that integration's settings, validated against the schema the
   * integration declares when the CLI loads the integrations.
   *
   * Two of them — `noemata` and `opentelemetry` — are required and install
   * whether or not they appear here: the packs and docs Noemata ships reference
   * their frames, so leaving one out means "install it with the project
   * defaults", never "leave it out". Naming one stays valid — that is where
   * per-integration settings would go — but it is never what enables it.
   */
  installed?: ProjectInstalledIntegrationsConfig;
  /**
   * Remove frame pack directories under `@frames/` whose integration is no
   * longer enabled. Defaults to `false`, giving users time to back up locally
   * extended frames before removal.
   */
  remove_orphans?: boolean;
  /**
   * Which skill hosts receive the integrations' skill packs. `true` (the
   * default) installs to every detected host; `false` installs none. A host
   * selector (`'claude'` | `'agents'` | `'cursor'`), or an array of them,
   * forces the install to exactly those hosts regardless of which are detected
   * on PATH. The `--skills` / `--no-skills` CLI flag takes precedence.
   *
   * The only switch the skills have: they install at the repository root, so
   * {@link external_edits} — which governs writes that *leave* the repository —
   * never applies to them.
   */
  skills?: boolean | SkillHost | SkillHost[];
  /**
   * Whether the integration install may write to files outside the repository the
   * project lives in (`~/.claude/settings.json` and other host-level config),
   * falling back to the project directory when it is not in a git tree.
   * Defaults to `true`. The `--external-edits` / `--no-external-edits` CLI flag
   * takes precedence.
   *
   * Scoped to what leaves the checkout — the writes the user cannot see in
   * `git status` and cannot undo by deleting the repo. Everything written
   * inside it is governed elsewhere: the integration install restores pack
   * files from source when a recorded base exists, and {@link skills} selects
   * the hosts for the agent skills.
   */
  external_edits?: boolean;
}

export const projectIntegrationsConfigSchema = ts.exact<ProjectIntegrationsConfig>()(
  ts.def(
    'ProjectIntegrationsConfig',
    ts.object(
      {
        packages: projectPackagesConfigSchema,
        installed: projectInstalledIntegrationsConfigSchema,
        remove_orphans: ts.boolean(),
        skills: ts.oneOf([
          ts.boolean(),
          ts.string(['claude', 'agents', 'cursor']),
          ts.array(ts.string(['claude', 'agents', 'cursor'])),
        ]),
        external_edits: ts.boolean(),
      },
      { additionalProperties: false },
    ),
  ),
);
