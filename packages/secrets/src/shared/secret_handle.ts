import { normalizeSecretPath } from '@noemata/frames-store/secret_path.ts';
import { SecretHandleError } from './secret_handle_error.ts';

/** An unresolved credential reference; contains no credential material or storage access. */
export class SecretHandle {
  readonly #path: string;

  constructor(path: string) {
    this.#path = normalizeSecretPath(path);
    Object.freeze(this);
  }

  get path(): string {
    return this.#path;
  }

  static is(value: unknown): value is SecretHandle {
    return value instanceof SecretHandle && #path in value;
  }

  toString(): never {
    throw new SecretHandleError();
  }

  toJSON(): never {
    throw new SecretHandleError();
  }

  [Symbol.toPrimitive](): never {
    throw new SecretHandleError();
  }
}
