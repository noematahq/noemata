const messages = {
  authentication:
    'Could not authenticate the encrypted credential. Check the retained credential key and the expected deployment, scope, path, and revision. The record may be invalid or damaged.',
  key: 'Invalid credential key configuration. Key IDs must use the revision identifier format; each key must contain 64 hexadecimal characters and must not be all zeros.',
  active_key: 'The active credential key ID is absent from the configured key ring.',
  size: 'The encrypted credential record exceeds the 65536-byte limit, including encryption and encoding overhead.',
  identity:
    'Credential identity requires a deployment, local or shared scope, and a valid revision identifier.',
};

/** Credential validation or authenticated encryption failed; contains no credential material. */
export class CredentialEncryptionError extends Error {
  readonly reason: keyof typeof messages;

  constructor(reason: keyof typeof messages = 'authentication') {
    super(messages[reason]);
    this.reason = reason;
    this.name = 'CredentialEncryptionError';
  }

  static is(value: unknown): value is CredentialEncryptionError {
    return value instanceof CredentialEncryptionError;
  }
}
