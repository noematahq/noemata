/**
 * Thrown while the prepared body of a template is written with holes, when a
 * record of the body depends on the value of a slot. The composer catches it
 * and composes the invocations of the template into each statement.
 */
export class SlotValueNeededError extends Error {
  constructor() {
    super('A record of a prepared template body depends on the value of a slot.');
    this.name = 'SlotValueNeededError';
  }

  static is(error: unknown): error is SlotValueNeededError {
    return error instanceof SlotValueNeededError;
  }
}

/**
 * Thrown while a fragment that a table would keep is composed, when an
 * invocation of a template below it composes over a fragment of one
 * statement: a body that no table of the chain keeps, or a body with the
 * names of a renaming level scope. A kept fragment cannot reference a
 * fragment of a statement. The composer catches it, and the enclosing node
 * or body keeps no fragment and composes into the statement's region.
 */
export class UnkeptBodyError extends Error {
  constructor() {
    super('A kept fragment would reference a template body that one statement holds.');
    this.name = 'UnkeptBodyError';
  }

  static is(error: unknown): error is UnkeptBodyError {
    return error instanceof UnkeptBodyError;
  }
}
