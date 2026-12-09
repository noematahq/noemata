/** Concurrent creation or a stale ciphertext hash; no credential material is retained. */
export class CredentialConflictError extends Error {
  constructor() {
    super(
      'The credential revision already exists or changed. Refresh its status before retrying; use a new revision to replace a value.',
    );
    this.name = 'CredentialConflictError';
  }
  static is(error: unknown): error is CredentialConflictError {
    return error instanceof CredentialConflictError;
  }
}

export class CredentialUnavailableError extends Error {
  constructor() {
    super(
      'The selected credential revision is missing or deleted. Provision a new revision and update the secret declaration.',
    );
    this.name = 'CredentialUnavailableError';
  }
  static is(error: unknown): error is CredentialUnavailableError {
    return error instanceof CredentialUnavailableError;
  }
}

/** Storage failures must not propagate backend queries or record contents. */
export class CredentialStorageError extends Error {
  constructor() {
    super('Credential storage failed. Check the deployment coordinator and database access.');
    this.name = 'CredentialStorageError';
  }
  static is(error: unknown): error is CredentialStorageError {
    return error instanceof CredentialStorageError;
  }
}

export class CredentialScopeError extends Error {
  constructor() {
    super(
      'The secret path does not match the selected credential store scope. Paths in .local directories require a local store; other paths require a shared store.',
    );
    this.name = 'CredentialScopeError';
  }
  static is(error: unknown): error is CredentialScopeError {
    return error instanceof CredentialScopeError;
  }
}

/** Thrown when the host has no store or env file for the kind of credential a declaration selects. */
export class CredentialWriteUnavailableError extends Error {
  constructor(credential: { managed: 'local' | 'shared' } | { env: {} }) {
    super(
      'env' in credential
        ? 'This host cannot write environment credentials. Environment credentials require the secrets.env grant and a project env file.'
        : `This host has no ${credential.managed} credential store.${credential.managed === 'shared' ? ' Set NOEMATA_ENCRYPTION_CREDENTIAL_KEY to the deployment credential key to access shared credentials.' : ''}`,
    );
    this.name = 'CredentialWriteUnavailableError';
  }

  static is(error: unknown): error is CredentialWriteUnavailableError {
    return error instanceof CredentialWriteUnavailableError;
  }
}
