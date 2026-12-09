/**
 * Thrown when a node declares an `id` that is already registered to
 * another node in the same view. Declared ids must be unique across the
 * view so each resolves to a single node.
 */
export class DuplicateNodeIdError extends Error {
  readonly id: string;
  readonly existingNodeId: string;
  readonly conflictingNodeId: string;

  constructor(options: { id: string; existingNodeId: string; conflictingNodeId: string }) {
    super(
      `Duplicate node id "${options.id}" — already registered at node "${options.existingNodeId}", cannot reuse at "${options.conflictingNodeId}"`,
    );
    this.name = 'DuplicateNodeIdError';
    this.id = options.id;
    this.existingNodeId = options.existingNodeId;
    this.conflictingNodeId = options.conflictingNodeId;
  }

  static is(error: unknown): error is DuplicateNodeIdError {
    return error instanceof DuplicateNodeIdError;
  }
}

/**
 * Thrown when a node declares an `id` that is not a valid identifier. The
 * id must match `[a-zA-Z_][a-zA-Z0-9_-]*` so it can stand alone as a node
 * id.
 */
export class InvalidNodeIdError extends Error {
  readonly id: unknown;

  constructor(options: { id: unknown; pattern: string }) {
    super(`Invalid node id ${JSON.stringify(options.id)} — must match pattern ${options.pattern}`);
    this.name = 'InvalidNodeIdError';
    this.id = options.id;
  }

  static is(error: unknown): error is InvalidNodeIdError {
    return error instanceof InvalidNodeIdError;
  }
}
