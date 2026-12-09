import type { CredentialReference } from '../shared/credential_client.ts';

/** The hash identifies the stored ciphertext or tombstone, never the plaintext. */
export type CredentialStatus =
  { missing: {} } | { stored: { hash: string } } | { deleted: { hash: string } };

/** Host-only storage; plaintext reads are reserved for authorized effects. */
export interface CredentialStore {
  create(reference: CredentialReference, value: string, signal: AbortSignal): Promise<void>;
  status(reference: CredentialReference, signal: AbortSignal): Promise<CredentialStatus>;
  /** Returns the status of each reference in one read, in the order of `references`. */
  statuses(
    references: readonly CredentialReference[],
    signal: AbortSignal,
  ): Promise<CredentialStatus[]>;
  read(reference: CredentialReference, signal: AbortSignal): Promise<string>;
  /** Permanently tombstones this revision if its ciphertext hash still matches. */
  delete(reference: CredentialReference, hash: string, signal: AbortSignal): Promise<void>;
}
