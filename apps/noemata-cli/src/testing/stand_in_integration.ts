import type { IntegrationDefinition } from '@noemata/integration-sdk';
import { shippedPackDir } from '../init/frame_pack_paths.ts';
import type { LoadedIntegration } from '../integrations/loaded_integration.ts';

/**
 * A loaded integration whose entry module is replaced, for tests that observe
 * what the integration install does with a contribution without touching the real
 * integration's files. Everything else (manifest, package directory, frames)
 * stays as loaded, so the test still exercises real packs.
 */
export function withStandInDefinition(
  integrations: LoadedIntegration[],
  id: string,
  definition: IntegrationDefinition,
  overrides: Partial<
    Pick<LoadedIntegration, 'framesDir' | 'skillsDir' | 'settingsSchema' | 'source' | 'packageName'>
  > = {},
): LoadedIntegration[] {
  return integrations.map((integration) =>
    integration.id === id ? { ...integration, ...overrides, definition } : integration,
  );
}

/** Manifest flags a stub may set, beside any field of the loaded shape. */
type StubOverrides = Partial<LoadedIntegration> & {
  requires?: string[];
  required?: boolean;
  hidden?: boolean;
};

/** A loaded integration with no files and an empty definition, for tests of the host's own logic. */
export function stubLoadedIntegration(
  id: string,
  overrides: StubOverrides = {},
): LoadedIntegration {
  const { requires = [], required = false, hidden = false, ...rest } = overrides;
  return {
    id,
    packageName: `@test/${id}`,
    version: '0.0.0',
    source: 'vendored',
    manifest: {
      name: id,
      icon: null,
      description: id,
      category: 'host',
      signals: [],
      requires,
      frames: null,
      skills: null,
      settings: null,
      revision_settings: [],
      required,
      hidden,
    },
    packageDir: `/packages/${id}`,
    packDir: shippedPackDir(id),
    framesDir: null,
    frameOverlays: [],
    skillsDir: null,
    settingsSchema: null,
    definition: {},
    ...rest,
  };
}

/** The loaded integration with `id`, failing loudly when the CLI does not ship it. */
export function requireIntegration(
  integrations: LoadedIntegration[],
  id: string,
): LoadedIntegration {
  const integration = integrations.find((entry) => entry.id === id);
  if (!integration) {
    throw new Error(`no shipped integration "${id}"`);
  }
  return integration;
}
