import os from 'node:os';
import {
  type Contribution,
  type ContributeStore,
  type DatabaseSelection,
  type InstalledIntegration,
  type IntegrationContext,
  type Logger,
  type OTLPTarget,
  type ProbeResult,
  installedIntegrationsOf,
} from '@noemata/integration-sdk';
import type { ProjectInstalledIntegrationsConfig } from '@noemata/project-config/integrations/integrations_config.ts';
import type { LoadedIntegration } from './loaded_integration.ts';
import { parseIntegrationSettings } from './settings.ts';

/** The per-project part of an integration context; the package directory is added per integration. */
export interface ProjectIntegrationContext {
  workspaceDir: string;
  logger: Logger;
  gitRoot?: string;
  database?: DatabaseSelection;
}

function integrationContext(
  project: ProjectIntegrationContext,
  integration: LoadedIntegration,
): IntegrationContext {
  return {
    platform: process.platform as IntegrationContext['platform'],
    arch: os.arch(),
    home: os.homedir(),
    workspaceDir: project.workspaceDir,
    gitRoot: project.gitRoot,
    packageDir: integration.packageDir,
    logger: project.logger,
    database: project.database,
  };
}

/**
 * A package without `probe()` is always available. A probe that throws counts
 * as unavailable with the error as its detail, so one package's failure does
 * not stop the other integrations from running.
 */
export async function probeIntegration(
  integration: LoadedIntegration,
  project: ProjectIntegrationContext,
): Promise<ProbeResult> {
  const probe = integration.definition.probe;
  if (!probe) {
    return { available: true };
  }
  try {
    return await probe(integrationContext(project, integration));
  } catch (error) {
    return {
      available: false,
      detail: `probe failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** What one enabled integration reported and wants applied. */
export interface IntegrationRun {
  integration: LoadedIntegration;
  probe: ProbeResult;
  settings: unknown;
  contribution: Contribution;
}

export interface RunIntegrationsOptions {
  project: ProjectIntegrationContext;
  installed: ProjectInstalledIntegrationsConfig | undefined;
  otlp: OTLPTarget;
  store: ContributeStore;
}

/**
 * Probe every enabled integration, then call `contribute()` on each in the
 * given order. Probes run concurrently; contributions run one after another so
 * a later integration sees the earlier ones' probes through `ctx.integrations`
 * and their file edits through the store.
 */
export async function runIntegrations(
  enabled: readonly LoadedIntegration[],
  options: RunIntegrationsOptions,
): Promise<IntegrationRun[]> {
  const probes = await Promise.all(
    enabled.map((integration) => probeIntegration(integration, options.project)),
  );
  const settings = enabled.map((integration) =>
    parseIntegrationSettings<unknown>(integration, options.installed),
  );
  const runs: IntegrationRun[] = [];
  for (const [index, integration] of enabled.entries()) {
    const view: InstalledIntegration[] = enabled.map((other, otherIndex) => ({
      id: other.id,
      name: other.manifest.name,
      version: other.version,
      settings: settings[otherIndex],
      probe: otherIndex < index ? probes[otherIndex] : undefined,
    }));
    const contribute = integration.definition.contribute;
    const contribution = contribute
      ? await contribute(probes[index], {
          ...integrationContext(options.project, integration),
          settings: settings[index],
          otlp: options.otlp,
          store: options.store,
          integrations: installedIntegrationsOf(view),
        })
      : {};
    runs.push({ integration, probe: probes[index], settings: settings[index], contribution });
  }
  return runs;
}
