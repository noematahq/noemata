import { createValidatorFromSchema, ts } from '@noemata/tinyschema';

/** Host grants for secret resolution; keep empty on shared instances. */
export interface SecretsConfig {
  /** Allow NOEMATA_SECRET_* environment credentials on this personal instance. */
  env?: {};
}

export const secretsConfigSchema = ts.exact<SecretsConfig>()(
  ts.object(
    { env: ts.object({}, { additionalProperties: false }) },
    { additionalProperties: false },
  ),
);

const validator = createValidatorFromSchema(secretsConfigSchema);

/** Only a valid, explicit environment grant enables credential access. */
export function environmentSecretsEnabled(config: unknown): boolean {
  return (
    typeof config === 'object' &&
    config !== null &&
    'env' in config &&
    config.env !== undefined &&
    validator.validate(config).valid
  );
}
