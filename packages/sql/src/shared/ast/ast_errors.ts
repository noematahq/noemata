/** Thrown when a region is read or written after its owner disposed it. */
export class ASTRegionDisposedError extends Error {
  readonly region: number;

  constructor(id: number) {
    super(`AST region ${id} is disposed.`);
    this.name = 'ASTRegionDisposedError';
    this.region = id;
  }

  static is(error: unknown): error is ASTRegionDisposedError {
    return error instanceof ASTRegionDisposedError;
  }
}

/** Thrown when a fragment references a region that the reader was not given. */
export class UnknownASTRegionError extends Error {
  readonly region: number;

  constructor(id: number) {
    super(`A fragment references AST region ${id}, which the reader does not hold.`);
    this.name = 'UnknownASTRegionError';
    this.region = id;
  }

  static is(error: unknown): error is UnknownASTRegionError {
    return error instanceof UnknownASTRegionError;
  }
}

/**
 * Thrown when a reader is given two regions with one ID. A region ID is
 * unique in the realm that created the region, so the two regions come from
 * different realms.
 */
export class DuplicateASTRegionError extends Error {
  readonly region: number;

  constructor(id: number) {
    super(`A reader was given two AST regions with the ID ${id}.`);
    this.name = 'DuplicateASTRegionError';
    this.region = id;
  }

  static is(error: unknown): error is DuplicateASTRegionError {
    return error instanceof DuplicateASTRegionError;
  }
}

/** Thrown when an offset or a string ID names a chunk that the region does not hold. */
export class UnknownASTChunkError extends Error {
  readonly region: number;
  readonly chunk: number;

  constructor(id: number, chunk: number) {
    super(`AST region ${id} holds no chunk ${chunk}.`);
    this.name = 'UnknownASTChunkError';
    this.region = id;
    this.chunk = chunk;
  }

  static is(error: unknown): error is UnknownASTChunkError {
    return error instanceof UnknownASTChunkError;
  }
}

/** Thrown when a reader resolves a hole outside every composition. */
export class UnfilledASTHoleError extends Error {
  readonly slot: number;

  constructor(slot: number) {
    super(`The hole of slot ${slot} is read outside a composition that fills it.`);
    this.name = 'UnfilledASTHoleError';
    this.slot = slot;
  }

  static is(error: unknown): error is UnfilledASTHoleError {
    return error instanceof UnfilledASTHoleError;
  }
}

/**
 * Thrown when a writer is given a value that the format cannot store, or
 * when a fragment or a region exceeds what a value word or a record can
 * address.
 */
export class ASTCapacityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ASTCapacityError';
  }

  static is(error: unknown): error is ASTCapacityError {
    return error instanceof ASTCapacityError;
  }
}

/**
 * Thrown when a fragment is read or referenced after its region freed the
 * chunk that held it, or when a holder's copy of the chunk is not the copy
 * the fragment was written against.
 */
export class ASTStaleFragmentError extends Error {
  readonly region: number;

  constructor(region: number, options?: ErrorOptions) {
    super(`A fragment of AST region ${region} is read after the region freed it.`, options);
    this.name = 'ASTStaleFragmentError';
    this.region = region;
  }

  static is(error: unknown): error is ASTStaleFragmentError {
    return error instanceof ASTStaleFragmentError;
  }
}

/** Thrown when a holder's view of a region is written or freed; only the owner of a region does either. */
export class ASTAdoptedRegionError extends Error {
  constructor(id: number, action: 'written' | 'freed') {
    super(`AST region ${id} is adopted and cannot be ${action}.`);
    this.name = 'ASTAdoptedRegionError';
  }

  static is(error: unknown): error is ASTAdoptedRegionError {
    return error instanceof ASTAdoptedRegionError;
  }
}

/**
 * Thrown when a detached region (`ASTRegion.detached`) takes a second
 * fragment, or when a reference record would name its fragment.
 */
export class ASTDetachedRegionError extends Error {
  constructor(action: 'written again' | 'referenced') {
    super(`A detached AST region holds one fragment, which cannot be ${action}.`);
    this.name = 'ASTDetachedRegionError';
  }

  static is(error: unknown): error is ASTDetachedRegionError {
    return error instanceof ASTDetachedRegionError;
  }
}

/**
 * Thrown when a worker's build has another format fingerprint than the build
 * that wrote the fragments (`astFormatFingerprint`): another word layout, or
 * another tag table of `dialect`. `dialect` is `null` for a task that carries
 * regions and no statement, which compares the layout alone.
 */
export class ASTFormatMismatchError extends Error {
  readonly dialect: string | null;

  constructor(dialect: string | null) {
    super(
      dialect === null
        ? 'A worker reads AST regions with another format than the build that wrote them.'
        : `A worker reads ${dialect} AST fragments with another format or tag table than the build that wrote them.`,
    );
    this.name = 'ASTFormatMismatchError';
    this.dialect = dialect;
  }

  static is(error: unknown): error is ASTFormatMismatchError {
    return error instanceof ASTFormatMismatchError;
  }
}

/** Thrown when a kept region is reset: its owner frees the chunks whose fragments it dropped. */
export class ASTKeptRegionResetError extends Error {
  constructor(id: number) {
    super(`AST region ${id} is kept and cannot be reset.`);
    this.name = 'ASTKeptRegionResetError';
  }

  static is(error: unknown): error is ASTKeptRegionResetError {
    return error instanceof ASTKeptRegionResetError;
  }
}

/**
 * Thrown when the values that carry regions between threads
 * (`ast_region_sync.ts`) do not have the layout that their reader expects:
 * a count that is negative or no integer, a run that ends after its
 * message, a sync of an unknown kind, or needs that name a disposal point
 * that the sender has not reached.
 */
export class ASTSyncError extends Error {
  readonly detail: string;

  constructor(detail: string) {
    super(`The values of an AST region transport are malformed: ${detail}.`);
    this.name = 'ASTSyncError';
    this.detail = detail;
  }

  static is(error: unknown): error is ASTSyncError {
    return error instanceof ASTSyncError;
  }
}
