import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';

/** Host-only credential access. Callers supply the declaration selected for their execution. */
export interface SecretResolver {
  /** Plaintext is for authorized effect code only; it must not become expression data or a checkpoint. */
  resolve(path: string, definition: SecretDefinition, signal: AbortSignal): Promise<string>;
}
