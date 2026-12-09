import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { CoordinatorLayer } from '@noemata/cwd/file_layer/coordinator';
import type { File } from '@noemata/cwd/file_system';
import {
  textContents,
  FileNotFoundError,
  StaleContentError,
  hashFileContents,
} from '@noemata/cwd/file_system';
import { SECRET_REVISION_PATTERN } from '@noemata/frames-schema/secrets/secret_revision.ts';
import { normalizeSecretPath } from '@noemata/frames-store/secret_path.ts';
import type { CredentialReference } from '../shared/credential_client.ts';
import { credentialStoragePrefix } from './credential_storage_path.ts';
import type { CredentialIdentity } from './credential_cipher.ts';
import { CredentialEncryptionError } from './credential_encryption_error.ts';
import type { CredentialStatus, CredentialStore } from './credential_store.ts';
import {
  CredentialConflictError,
  CredentialStorageError,
  CredentialScopeError,
} from './credential_store_errors.ts';

const revisionPattern = new RegExp(SECRET_REVISION_PATTERN);

/**
 * Reads and writes credential records for one deployment scope. Status reads
 * use record presence and tombstones, so they need no credential key. Keep
 * the records' layer out of file APIs.
 */
export class CredentialRecords implements Pick<CredentialStore, 'status' | 'statuses'> {
  readonly #layer: CoordinatorLayer;
  readonly #deployment: string;
  readonly #scope: CredentialIdentity['scope'];
  readonly #prefix: string;

  constructor(deployment: string, scope: CredentialIdentity['scope'], coordinator: Coordinator) {
    this.#prefix = credentialStoragePrefix(deployment, scope);
    this.#scope = scope;
    this.#deployment = deployment;
    this.#layer = new CoordinatorLayer({
      id: 'credentials',
      coordinator,
      scope: { patterns: [`${this.#prefix}**`], exclude: [] },
    });
  }

  async status(reference: CredentialReference, signal: AbortSignal): Promise<CredentialStatus> {
    return statusOf(await this.file(this.identity(reference), signal));
  }

  async statuses(
    references: readonly CredentialReference[],
    signal: AbortSignal,
  ): Promise<CredentialStatus[]> {
    const identities = references.map((reference) => this.identity(reference));
    return (await this.files(identities, signal)).map(statusOf);
  }

  /** Returns the identity of `reference`. Throws for an invalid revision or a reference in another scope. */
  identity(reference: CredentialReference): CredentialIdentity {
    if (!revisionPattern.test(reference.revision)) {
      throw new CredentialEncryptionError('identity');
    }
    const path = normalizeSecretPath(reference.path);
    if (isLocalPath(path) !== (this.#scope === 'local')) {
      throw new CredentialScopeError();
    }
    return {
      deployment: this.#deployment,
      scope: this.#scope,
      path,
      revision: reference.revision,
    };
  }

  /** Returns the record of `identity`, or `null` when no record exists. */
  async file(identity: CredentialIdentity, signal: AbortSignal): Promise<File | null> {
    const [file = null] = await this.files([identity], signal);
    return file;
  }

  /**
   * Writes `value` as the record of `identity` when the record's hash is
   * `hash`, or when no record exists for a `null` hash. Throws
   * {@link CredentialConflictError} when the condition does not hold.
   */
  async write(
    identity: CredentialIdentity,
    value: string,
    hash: string | null,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const [result] = await this.#layer.mutate(
        [
          {
            write: {
              path: this.path(identity),
              contents: { string: value },
              hash: hashFileContents({ string: value }),
              condition: hash === null ? { ifAbsent: {} } : { ifMatch: hash },
            },
          },
        ],
        signal,
      );
      signal.throwIfAborted();
      if (result && 'success' in result) {
        return;
      }
      if (result && 'error' in result && StaleContentError.is(result.error)) {
        throw new CredentialConflictError();
      }
      throw new CredentialStorageError();
    } catch (error) {
      signal.throwIfAborted();
      if (CredentialConflictError.is(error)) {
        throw error;
      }
      throw new CredentialStorageError();
    }
  }

  private path(identity: CredentialIdentity): string {
    return `${this.#prefix}${identity.path.slice('@frames/'.length)}/${identity.revision}.json`;
  }

  /** Reads the records of `identities` in one read; `null` for a missing record. */
  private async files(
    identities: readonly CredentialIdentity[],
    signal: AbortSignal,
  ): Promise<(File | null)[]> {
    if (identities.length === 0) {
      return [];
    }
    try {
      signal.throwIfAborted();
      const results = await this.#layer.read(
        identities.map((identity) => ({ path: this.path(identity), hash: null })),
        signal,
      );
      signal.throwIfAborted();
      return results.map((result) => {
        if ('file' in result) {
          return result.file;
        }
        if (FileNotFoundError.is(result.error)) {
          return null;
        }
        throw new CredentialStorageError();
      });
    } catch {
      signal.throwIfAborted();
      throw new CredentialStorageError();
    }
  }
}

/** Whether `file` is a tombstone that a deletion wrote. */
export function isDeleted(file: File): boolean {
  try {
    const value: unknown = JSON.parse(textContents(file.contents));
    if (
      typeof value !== 'object' ||
      value === null ||
      Object.keys(value).length !== 1 ||
      !('deleted' in value)
    ) {
      return false;
    }
    const deleted = value.deleted;
    return (
      typeof deleted === 'object' &&
      deleted !== null &&
      Object.keys(deleted).length === 2 &&
      'version' in deleted &&
      deleted.version === 1 &&
      'id' in deleted &&
      typeof deleted.id === 'string'
    );
  } catch {
    // Invalid records are left to the authenticated decoder, which reports a safe error.
    return false;
  }
}

function statusOf(file: File | null): CredentialStatus {
  if (file === null) {
    return { missing: {} };
  }
  return isDeleted(file) ? { deleted: { hash: file.hash } } : { stored: { hash: file.hash } };
}
