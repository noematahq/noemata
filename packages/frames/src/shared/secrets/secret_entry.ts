import type { CredentialAvailability } from '@noemata/frames-schema/secrets/credential_availability.ts';
import type { FileFrame } from '../store/file_frame.ts';

/** A secret declaration in the workspace and the status of its credential. */
export interface SecretEntry {
  /** The declaration path, which `@expr/secret` takes to reference the secret. */
  ref: string;
  /** The file name without `.secret.json`. */
  name: string;
  /** Workspace path of the `*.secret.json` file. */
  path: string;
  /** The frame and route hosting the declaration, or `null` when no frame hosts it. */
  fileFrame: FileFrame | null;
  /** Whether the declaration is in a local directory and uses the local credential store. */
  local: boolean;
  description: string | null;
  /** `managed` for a credential in a credential store, `env` for an environment variable. */
  source: 'managed' | 'env';
  /** The managed revision that the declaration selects, or `null` for an environment source. */
  revision: string | null;
  /** The environment variable that the declaration reads, or `null` for a managed source. */
  env: string | null;
  /** Whether the credential is available, or `null` when its status check failed. */
  status: CredentialAvailability | null;
}

export interface SecretListing {
  /**
   * Declarations sorted by path. Declarations that fail to load are omitted
   * and reported in `errors`.
   */
  entries: SecretEntry[];
  /** Errors by declaration path. */
  errors: Map<string, Error[]>;
}
