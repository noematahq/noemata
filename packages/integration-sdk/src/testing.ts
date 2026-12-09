import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ContributeContext,
  InstalledIntegration,
  IntegrationContext,
  Logger,
  OTLPTarget,
} from './context.ts';
import { InMemoryContributeStore } from './contribute_store.ts';
import type { IntegrationDefinition } from './integration.ts';
import { installedIntegrationsOf } from './installed_integrations.ts';

export { InMemoryContributeStore };

export interface TestContextOverrides {
  platform?: IntegrationContext['platform'];
  arch?: string;
  home?: string;
  workspaceDir?: string;
  gitRoot?: string;
  packageDir?: string;
  logger?: Logger;
}

export interface TestContextHandle {
  ctx: IntegrationContext;
  tmpDir: string;
  cleanup(): void;
}

/**
 * An `IntegrationContext` whose `home` and `workspaceDir` are fresh
 * directories under a tmpdir. Call `cleanup()` to remove it.
 */
export function makeTestContext(overrides: TestContextOverrides = {}): TestContextHandle {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'noemata-integration-test-'));
  const home = overrides.home ?? path.join(tmpDir, 'home');
  const workspaceDir = overrides.workspaceDir ?? path.join(tmpDir, 'workspace');
  const packageDir = overrides.packageDir ?? path.join(tmpDir, 'package');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(packageDir, { recursive: true });

  const ctx: IntegrationContext = {
    platform: overrides.platform ?? 'linux',
    arch: overrides.arch ?? 'arm64',
    home,
    workspaceDir,
    gitRoot: overrides.gitRoot,
    packageDir,
    logger: overrides.logger ?? createNullLogger(),
  };

  return {
    ctx,
    tmpDir,
    cleanup(): void {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

export interface TestContributeContextOverrides<
  TSettings = Record<string, never>,
> extends TestContextOverrides {
  otlp?: OTLPTarget;
  store?: InMemoryContributeStore;
  settings?: TSettings;
  integrations?: InstalledIntegration[];
}

export interface TestContributeContextHandle<TSettings = Record<string, never>> {
  ctx: ContributeContext<TSettings>;
  store: InMemoryContributeStore;
  tmpDir: string;
  cleanup(): void;
}

/**
 * Extends {@link makeTestContext} with an in-memory store, a local OTLP target,
 * empty settings, and no installed integrations. Override these values through
 * `overrides`.
 */
export function makeTestContributeContext<TSettings = Record<string, never>>(
  overrides: TestContributeContextOverrides<TSettings> = {},
): TestContributeContextHandle<TSettings> {
  const { ctx, tmpDir, cleanup } = makeTestContext(overrides);
  const store = overrides.store ?? new InMemoryContributeStore();
  const otlp: OTLPTarget = overrides.otlp ?? {
    endpoint: 'http://localhost:4318',
    protocol: 'http/protobuf',
  };
  return {
    ctx: {
      ...ctx,
      store,
      otlp,
      settings: overrides.settings ?? ({} as TSettings),
      integrations: installedIntegrationsOf(overrides.integrations ?? []),
    },
    store,
    tmpDir,
    cleanup,
  };
}

/** Logger that discards every record. */
export function createNullLogger(): Logger {
  const noop = (): void => {};
  return { debug: noop, info: noop, warn: noop, error: noop };
}

/**
 * A definition with both functions present, for tests that call them
 * directly. Throws when the entry module leaves one out.
 */
export function requireDefinition<TMeta, TSettings>(
  definition: IntegrationDefinition<TMeta, TSettings>,
): Required<IntegrationDefinition<TMeta, TSettings>> {
  const { probe, contribute } = definition;
  if (!probe || !contribute) {
    throw new Error('integration defines no probe() or contribute()');
  }
  return { probe, contribute };
}
