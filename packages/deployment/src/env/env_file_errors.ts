/**
 * Thrown when a value has no `.env` spelling that reads back unchanged.
 *
 * The format has no escape mechanism — dotenv strips the surrounding quotes and,
 * inside double quotes, expands `\n` and `\r`, but unescapes nothing — so a
 * value carrying both quote characters *and* a `#` cannot be written at all:
 * every quoting leaves the `#` starting a comment or a quote closing early.
 * Rather than write something that would be read back subtly different (a
 * password truncated at a `#` is the failure this class exists to prevent), the
 * write is refused and the caller told where to put the value instead.
 */
export class UnrepresentableEnvValueError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(
      `Cannot write ${key} to .env: no quoting of its value reads back unchanged ` +
        '(the .env format has no escape mechanism). ' +
        `Set ${key} in the environment instead, which takes precedence over .env.`,
    );
    this.name = 'UnrepresentableEnvValueError';
    this.key = key;
  }

  static is(error: unknown): error is UnrepresentableEnvValueError {
    return error instanceof UnrepresentableEnvValueError;
  }
}

/** Thrown when another writer holds an env file's lock for too long. */
export class EnvFileConflictError extends Error {
  readonly path: string;

  constructor(path: string, options?: ErrorOptions) {
    super(`Another process is updating ${path}. Try again.`, options);
    this.name = 'EnvFileConflictError';
    this.path = path;
  }

  static is(error: unknown): error is EnvFileConflictError {
    return error instanceof EnvFileConflictError;
  }
}
