export class RegistryTypeNotRegisteredError extends Error {
  readonly type: string;

  constructor(type: string) {
    super(`No factory registered for type "${type}"`);
    this.name = 'RegistryTypeNotRegisteredError';
    this.type = type;
  }

  static is(error: unknown): error is RegistryTypeNotRegisteredError {
    return error instanceof RegistryTypeNotRegisteredError;
  }
}

/** A group's module did not provide an instance for one of the group's registered types. */
export class RegistryGroupTypeMissingError extends Error {
  readonly type: string;

  constructor(type: string) {
    super(`Group module provides no instance for type "${type}"`);
    this.name = 'RegistryGroupTypeMissingError';
    this.type = type;
  }

  static is(error: unknown): error is RegistryGroupTypeMissingError {
    return error instanceof RegistryGroupTypeMissingError;
  }
}
