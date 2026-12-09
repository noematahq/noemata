import {
  coalesceSchemaErrors,
  createValidatorFromJSONSchema,
  type JSONSchemaObjectType,
} from '@noemata/tinyschema';
import type { ProjectInstalledIntegrationsConfig } from '@noemata/project-config/integrations/integrations_config.ts';
import { IntegrationSettingsError } from './settings_errors.ts';

/**
 * An integration's `settings.schema.json`: an object schema, with the
 * document-level `$schema` keyword the file carries.
 */
export type IntegrationSettingsSchema = JSONSchemaObjectType & { $schema?: string };

/** The schema of an integration that declares none: only `{}` is accepted. */
export const EMPTY_SETTINGS_SCHEMA: IntegrationSettingsSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

/** What {@link parseIntegrationSettings} needs from an integration. */
export interface SettingsOwner {
  id: string;
  settingsSchema: IntegrationSettingsSchema | null;
}

type Validator = ReturnType<typeof createValidatorFromJSONSchema>;

const validators = new WeakMap<IntegrationSettingsSchema, Validator>();

function validatorFor(schema: IntegrationSettingsSchema): Validator {
  let validator = validators.get(schema);
  if (!validator) {
    validator = createValidatorFromJSONSchema(schema);
    validators.set(schema, validator);
  }
  return validator;
}

/**
 * The integration's entry under `installed`, validated against its settings
 * schema. An absent entry is `{}`. Throws {@link IntegrationSettingsError}
 * naming every failing path.
 */
export function parseIntegrationSettings<TSettings>(
  integration: SettingsOwner,
  installed: ProjectInstalledIntegrationsConfig | undefined,
): TSettings {
  const entry: unknown = installed?.[integration.id] ?? {};
  const result = validatorFor(integration.settingsSchema ?? EMPTY_SETTINGS_SCHEMA).validate(entry);
  if (!result.valid) {
    throw new IntegrationSettingsError(integration.id, coalesceSchemaErrors(result.errors));
  }
  // Validated against the schema `TSettings` describes.
  return entry as TSettings;
}

/** Returns the revision settings keys that `schema` does not declare under `properties`. */
export function revisionSettingsProblems(
  revisionSettings: readonly string[],
  schema: IntegrationSettingsSchema | null,
): string[] {
  const undeclared = revisionSettings.filter((key) => schema?.properties[key] === undefined);
  return undeclared.length === 0
    ? []
    : [
        `"revision_settings" lists ${undeclared.map((key) => `"${key}"`).join(', ')}, which the settings schema does not declare`,
      ];
}

/** What {@link parseRevisionSettings} needs from an integration. */
export interface RevisionSettingsOwner extends SettingsOwner {
  manifest: { revision_settings: readonly string[] };
}

/**
 * Returns values for the `revision_settings` keys set in the integration's
 * `installed` entry. Unset keys are omitted. When the manifest lists keys, the
 * entire entry is validated against the integration's settings schema.
 */
export function parseRevisionSettings(
  integration: RevisionSettingsOwner,
  installed: ProjectInstalledIntegrationsConfig | undefined,
): Record<string, unknown> {
  const keys = integration.manifest.revision_settings;
  if (keys.length === 0) {
    return {};
  }
  const entry = parseIntegrationSettings<Record<string, unknown>>(integration, installed);
  return Object.fromEntries(
    keys.filter((key) => entry[key] !== undefined).map((key) => [key, entry[key]]),
  );
}
