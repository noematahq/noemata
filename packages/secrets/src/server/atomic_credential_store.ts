import { randomUUID } from 'node:crypto';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { textContents } from '@noemata/cwd/file_system';
import type { CredentialReference } from '../shared/credential_client.ts';
import type { CredentialCipher, CredentialIdentity } from './credential_cipher.ts';
import { CredentialRecords, isDeleted } from './credential_records.ts';
import type { CredentialStatus, CredentialStore } from './credential_store.ts';
import { CredentialUnavailableError } from './credential_store_errors.ts';

/** Encrypted values in the selected scope's coordinator; never mount its layer in file APIs. */
export class AtomicCredentialStore implements CredentialStore {
  readonly #records: CredentialRecords;
  readonly #cipher: CredentialCipher;

  constructor(
    deployment: string,
    scope: CredentialIdentity['scope'],
    coordinator: Coordinator,
    cipher: CredentialCipher,
  ) {
    this.#records = new CredentialRecords(deployment, scope, coordinator);
    this.#cipher = cipher;
  }

  async create(reference: CredentialReference, value: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const identity = this.#records.identity(reference);
    const encrypted = this.#cipher.encrypt(identity, value);
    await this.#records.write(identity, encrypted, null, signal);
  }

  status(reference: CredentialReference, signal: AbortSignal): Promise<CredentialStatus> {
    return this.#records.status(reference, signal);
  }

  statuses(
    references: readonly CredentialReference[],
    signal: AbortSignal,
  ): Promise<CredentialStatus[]> {
    return this.#records.statuses(references, signal);
  }

  async read(reference: CredentialReference, signal: AbortSignal): Promise<string> {
    const identity = this.#records.identity(reference);
    const file = await this.#records.file(identity, signal);
    if (file === null || isDeleted(file)) {
      throw new CredentialUnavailableError();
    }
    signal.throwIfAborted();
    return this.#cipher.decrypt(identity, textContents(file.contents));
  }

  async delete(reference: CredentialReference, hash: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await this.#records.write(
      this.#records.identity(reference),
      JSON.stringify({ deleted: { version: 1, id: randomUUID() } }),
      hash,
      signal,
    );
  }
}
