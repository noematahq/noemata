export class HooksNotActiveError extends Error {
  constructor() {
    super('Hooks can only be called during a resolve cycle');
    this.name = 'HooksNotActiveError';
  }

  static is(error: unknown): error is HooksNotActiveError {
    return error instanceof HooksNotActiveError;
  }
}

export class HookCountMismatchError extends Error {
  constructor(hooksId: string, type: string, expected: number, actual: number) {
    super(
      `Hook count mismatch in "${hooksId}": expected ${expected} hooks, but ${actual} were called (last type: "${type}")`,
    );
    this.name = 'HookCountMismatchError';
  }

  static is(error: unknown): error is HookCountMismatchError {
    return error instanceof HookCountMismatchError;
  }
}

export class HookTypeMismatchError extends Error {
  constructor(hooksId: string, key: number, expected: string, actual: string) {
    super(
      `Hook type mismatch at index ${key} in "${hooksId}": expected "${expected}", got "${actual}"`,
    );
    this.name = 'HookTypeMismatchError';
  }

  static is(error: unknown): error is HookTypeMismatchError {
    return error instanceof HookTypeMismatchError;
  }
}

export class HookCycleReentryError extends Error {
  constructor(hooksId: string) {
    super(`Hooks "${hooksId}" started a cycle while its previous cycle was still running`);
    this.name = 'HookCycleReentryError';
  }

  static is(error: unknown): error is HookCycleReentryError {
    return error instanceof HookCycleReentryError;
  }
}

/**
 * Thrown when `useKeyedScopes(...).run(key)` is given a key outside the
 * declared set. Such a scope is pruned again next cycle, so its hooks would
 * re-initialise every render — state that quietly refuses to stick.
 */
export class UndeclaredScopeKeyError extends Error {
  readonly key: string;

  constructor(key: string, declared: readonly string[]) {
    super(
      `Keyed scope "${key}" was run but not declared. ` +
        `useKeyedScopes was given [${declared.join(', ')}] — a key it does not know about ` +
        'is not kept alive, so its hooks would reset every cycle.',
    );
    this.name = 'UndeclaredScopeKeyError';
    this.key = key;
  }

  static is(error: unknown): error is UndeclaredScopeKeyError {
    return error instanceof UndeclaredScopeKeyError;
  }
}
