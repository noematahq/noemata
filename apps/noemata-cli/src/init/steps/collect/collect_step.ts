import * as clack from '@clack/prompts';
import pick from 'lodash-es/pick.js';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type {
  ProjectCollectConfig,
  ProjectCollectorConfig,
} from '@noemata/project-config/collect/collect_config.ts';
import type {
  ProjectIntegrationsConfig,
  ProjectInstalledIntegrationsConfig,
} from '@noemata/project-config/integrations/integrations_config.ts';
import type { ProjectDBConfig, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { probeSelectableIntegrations } from '../../../integrations/probe_selectable.ts';
import { loadIntegrations } from '../../../integrations/load_integrations.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';
import { promptURL } from '../../../util/prompt_url.ts';

const DEFAULT_EXTERNAL_HOSTS = 'http://localhost:4318';

/**
 * Asks for the collector and the integrations to install. `portOffset` is the
 * worktree port offset of the project, which the integration probes use to
 * reach a managed ClickHouse.
 */
export async function runCollectStep(
  existing: ProjectConfig | undefined,
  options: { useDefaults?: boolean; portOffset: number },
): Promise<ProjectConfig> {
  // Quick-setup path: default the collector to a local binary (the same default
  // ClickHouse takes) and ask only the genuinely per-user choice — which
  // integrations to install.
  if (options.useDefaults) {
    const collector: ProjectCollectorConfig = existing?.collect?.collector ?? { binary: {} };
    const integrations = await runIntegrationsStep(
      existing?.integrations,
      existing?.db,
      options.portOffset,
    );
    return { ...existing, collect: { ...existing?.collect, collector }, integrations };
  }

  const collector = await runCollectorStep(existing?.collect?.collector);
  const integrations = await runIntegrationsStep(
    existing?.integrations,
    existing?.db,
    options.portOffset,
  );

  const collect: ProjectCollectConfig = { ...existing?.collect, collector };

  return { ...existing, collect, integrations };
}

async function runCollectorStep(
  existing?: ProjectCollectorConfig,
): Promise<ProjectCollectorConfig> {
  const existingType = existing ? fromExternalVariant(existing).type : 'binary';
  // The wizard only offers binary/external; a forward-compat `docker` config
  // falls back to highlighting `binary` in the picker.
  const current = existingType === 'external' ? 'external' : 'binary';

  const variant = answerOrExit(
    await clack.select<'binary' | 'external'>({
      message: 'How should the OTel collector be run?',
      options: [
        {
          value: 'binary' as const,
          label: 'Binary',
          hint: 'Downloads otelcol-contrib into ~/.noemata/bin',
        },
        {
          value: 'external' as const,
          label: 'External',
          hint: 'Connects to an existing OTLP endpoint',
        },
      ],
      initialValue: current,
    }),
  );

  const matched = existing ? fromExternalVariant(existing) : undefined;

  if (variant === 'external') {
    const prev = matched?.type === 'external' ? matched.value : undefined;
    const hosts = await promptURL('OTLP HTTP endpoint', prev?.hosts ?? DEFAULT_EXTERNAL_HOSTS);
    return { external: { ...prev, hosts } };
  }
  // The managed binary variant carries through every prev field unchanged — the
  // user picked a mode and that's all the wizard asks. Advanced overrides
  // (version, ports) live in noemata.json. Switching variants resets prev.
  return { binary: matched?.type === 'binary' ? matched.value : {} };
}

async function runIntegrationsStep(
  existing: ProjectIntegrationsConfig | undefined,
  db: ProjectDBConfig | undefined,
  portOffset: number,
): Promise<ProjectIntegrationsConfig> {
  // Detect the integrations the host actually exposes so the user isn't asked
  // to enable something we already know won't work. The required ones are never
  // offered — they install regardless, so `installed` doesn't have to name them.
  const [selectable, integrations] = await Promise.all([
    probeSelectableIntegrations(process.cwd(), db, portOffset),
    loadIntegrations(),
  ]);
  const requiredIds = new Set(
    integrations
      .filter((integration) => integration.manifest.required)
      .map((integration) => integration.id),
  );
  const shippedIds = new Set(integrations.map((integration) => integration.id));

  const previousIds = new Set(Object.keys(existing?.installed ?? {}));
  const selected =
    selectable.length > 0
      ? await pickIntegrations(
          selectable.map((integration) => ({
            id: integration.id,
            name: integration.manifest.name,
          })),
          previousIds,
        )
      : [];

  // An entry carries that integration's settings (`claude_code.redact_content`,
  // its hook mode), and the picker decides membership only — so an id that
  // survives keeps the entry the project already had. Required integrations are
  // never added by the wizard, since they install regardless, but one the
  // project already lists is kept for the same reason. A package installed
  // from npm is never offered either (`noemata integration add` and `remove`
  // manage it), so the picker leaves its entry alone.
  const kept = [...previousIds].filter(
    (id) => requiredIds.has(id) || !shippedIds.has(id) || selected.includes(id),
  );
  const installed: ProjectInstalledIntegrationsConfig = {
    ...pick(existing?.installed ?? {}, kept),
    ...Object.fromEntries(selected.filter((id) => !previousIds.has(id)).map((id) => [id, {}])),
  };

  // Carry `existing` through: this step owns `installed`, and every other key
  // here — `skills`, `remove_orphans`, `external_edits` — is set outside the
  // wizard or by a later step, so rebuilding the object from scratch would
  // drop whatever the user put there.
  return { ...existing, installed };
}

/**
 * Ask which of the detected integrations to install, seeded with the ones the
 * project already lists (or all of them, for a project that lists none).
 */
async function pickIntegrations(
  selectable: { id: string; name: string }[],
  previousIds: Set<string>,
): Promise<string[]> {
  const options = selectable.map((integration) => ({
    value: integration.id,
    label: integration.name,
  }));
  const initialValues = options.map((option) => option.value).filter((id) => previousIds.has(id));

  return answerOrExit(
    await clack.multiselect<string>({
      message: 'Which integrations should we install?',
      options,
      initialValues: initialValues.length > 0 ? initialValues : options.map((o) => o.value),
      required: false,
    }),
  );
}
