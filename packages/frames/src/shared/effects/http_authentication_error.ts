import { SecretResolutionError } from '@noemata/secrets/shared/secret_resolution_error.ts';
import { HTTPEffectError } from './http_errors.ts';

const messages = {
  unavailable:
    'This host does not allow secret resolution. For environment-backed secrets, enable secrets.env in the host configuration.',
  header_conflict: 'Use either authentication or an Authorization header, not both.',
  secret_handle: 'The bearer token or Basic password must be an @expr/secret reference.',
  missing_declaration:
    'The secret reference has no declaration in this workflow snapshot. Check the .secret.json path and reload the workflow after publishing the declaration.',
  credential_size: 'The credential exceeds the HTTP request size limit.',
  bearer_format:
    'The bearer credential is empty or contains invalid characters. Store the token without a Bearer prefix or surrounding whitespace.',
  basic_username: 'The Basic username must be a string without colons or control characters.',
  basic_password: 'The Basic password must not contain control characters.',
  resolution:
    'The host could not resolve the credential. Check the secret source and host configuration.',
};

type HTTPAuthenticationErrorReason = keyof typeof messages | SecretResolutionError['reason'];

/** Authentication failure with a fixed message that cannot contain credential material. */
export class HTTPAuthenticationError extends HTTPEffectError {
  readonly reason: HTTPAuthenticationErrorReason;

  constructor(reason: HTTPAuthenticationErrorReason) {
    super('authentication');
    this.name = 'HTTPAuthenticationError';
    this.reason = reason;
    const message =
      reason === 'unsupported_source' || reason === 'forbidden_env' || reason === 'missing_env'
        ? new SecretResolutionError(reason).message
        : messages[reason];
    this.message = `@expr/http authentication: ${message}`;
  }

  static override is(value: unknown): value is HTTPAuthenticationError {
    return value instanceof HTTPAuthenticationError;
  }
}
