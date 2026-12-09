import type { IntegrationDefinition, IntegrationManifest } from '@noemata/integration-sdk';
import type { IntegrationSettingsSchema } from './settings.ts';

/** Where an integration's package came from. */
type IntegrationSource =
  /** The package that ships with the CLI. */
  | 'vendored'
  /** A package installed in the project's `node_modules`. */
  | 'package';

/**
 * An integration the CLI has resolved from a package: its manifest, where its
 * files are, and its entry module's definition.
 */
export interface LoadedIntegration {
  /** The id the package's manifest declares: its `id`, or the key under `integrations`. */
  id: string;
  packageName: string;
  /** The package's version. */
  version: string;
  source: IntegrationSource;
  manifest: IntegrationManifest;
  /** Absolute path of the package root, which the manifest's paths are relative to. */
  packageDir: string;
  /** Directory under `@frames/`: `@<id>` for shipped integrations and `<id>` for other packages. */
  packDir: string;
  /** Absolute path of the frame pack, or `null` when the package ships none. */
  framesDir: string | null;
  /**
   * Directories unioned into the frame pack on top of {@link framesDir}. Only
   * the shipped `noemata` integration has one: the `@noemata/docs` content
   * tree, which the CLI owns.
   */
  frameOverlays: readonly string[];
  /** Absolute path of the skill pack, or `null` when the package ships none. */
  skillsDir: string | null;
  /** The parsed settings schema, or `null` when the package accepts only `{}`. */
  settingsSchema: IntegrationSettingsSchema | null;
  definition: IntegrationDefinition;
}

/** Why a package under `integrations.packages`, or an id under `integrations.installed`, did not load. */
export interface IntegrationLoadProblem {
  id: string;
  reason: string;
}
