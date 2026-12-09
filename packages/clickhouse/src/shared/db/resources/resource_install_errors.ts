import { ensureError } from '@noemata/std/error.ts';

/** Reports errors that prevented resource declarations from loading or resolving. */
export class ResourceDeclarationsError extends AggregateError {
  constructor(errors: readonly Error[]) {
    super(
      errors,
      `The declared resources cannot be planned: ${errors.map((error) => error.message).join('; ')}`,
    );
    this.name = 'ResourceDeclarationsError';
  }

  static is(error: unknown): error is ResourceDeclarationsError {
    return error instanceof ResourceDeclarationsError;
  }
}

/** Reports missing privileges required by an installation plan. */
export class MissingResourceGrantsError extends Error {
  readonly user: string;
  /** Lists missing privileges by table or view, using the names from the plan. */
  readonly missing: ReadonlyMap<string, readonly string[]>;

  constructor(user: string, missing: ReadonlyMap<string, readonly string[]>) {
    const listed = [...missing]
      .map(([table, privileges]) => `${privileges.join(', ')} on ${table}`)
      .join('; ');
    super(
      `The ClickHouse user "${user}" cannot install the declared resources. Missing grants: ${listed}.`,
    );
    this.name = 'MissingResourceGrantsError';
    this.user = user;
    this.missing = missing;
  }

  static is(error: unknown): error is MissingResourceGrantsError {
    return error instanceof MissingResourceGrantsError;
  }
}

/**
 * A resource installation step failed.
 */
export class ResourceStepError extends Error {
  /** The physical table whose plan the step belongs to. */
  readonly table: string;
  /** The declaration the step installs. */
  readonly resource: string;

  constructor(table: string, resource: string, step: string, options: { cause: unknown }) {
    const reason = ensureError(options.cause).message;
    super(`Installing "${resource}" on ${table} failed at "${step}": ${reason}`, options);
    this.name = 'ResourceStepError';
    this.table = table;
    this.resource = resource;
  }

  static is(error: unknown): error is ResourceStepError {
    return error instanceof ResourceStepError;
  }
}

/** The failed steps `error` reports, or `null` when it is not a step failure. */
export function resourceStepFailures(error: unknown): ResourceStepError[] | null {
  if (ResourceStepError.is(error)) {
    return [error];
  }
  if (
    error instanceof AggregateError &&
    error.errors.length > 0 &&
    error.errors.every(ResourceStepError.is)
  ) {
    return error.errors;
  }
  return null;
}

/**
 * The materialized view query failed before view creation.
 */
export class ResourceProbeError extends Error {
  constructor(probe: string, options: { cause: unknown }) {
    const reason = ensureError(options.cause).message;
    super(`${probe} failed; the materialized view was not created: ${reason}`, options);
    this.name = 'ResourceProbeError';
  }

  static is(error: unknown): error is ResourceProbeError {
    return error instanceof ResourceProbeError;
  }
}

/**
 * Materialized view creation took longer than the cutover lead on each attempt.
 */
export class ResourceCutoverError extends Error {
  constructor(creationMs: number, leadMs: number) {
    super(
      `Creating the materialized view took ${creationMs} ms, longer than the ${leadMs} ms ` +
        'before its cutover, on every attempt.',
    );
    this.name = 'ResourceCutoverError';
  }

  static is(error: unknown): error is ResourceCutoverError {
    return error instanceof ResourceCutoverError;
  }
}

/** Reports a failed mutation started by an installation step. */
export class ResourceMutationError extends Error {
  readonly mutation: string;

  constructor(mutation: string, reason: string) {
    super(`Mutation ${mutation} failed: ${reason}`);
    this.name = 'ResourceMutationError';
    this.mutation = mutation;
  }

  static is(error: unknown): error is ResourceMutationError {
    return error instanceof ResourceMutationError;
  }
}

/** Reports inserts still running when a drain step's wait ended. */
export class ResourceDrainError extends Error {
  /** The query IDs of the inserts still running. */
  readonly queries: readonly string[];

  constructor(queries: readonly string[], waitedMs: number) {
    super(
      `${queries.length} insert(s) that started before the materialized views were dropped were still running after ${Math.round(waitedMs / 1000)} s: ${queries.join(', ')}. Run the command again to drop the remaining tables.`,
    );
    this.name = 'ResourceDrainError';
    this.queries = queries;
  }

  static is(error: unknown): error is ResourceDrainError {
    return error instanceof ResourceDrainError;
  }
}

/** Reports that another installation holds this deployment's resource lock. */
export class ResourceInstallLockedError extends Error {
  readonly deployment: string;
  /** Identifies the lock holder, or `null` when the coordinator cannot determine it. */
  readonly holder: string | null;

  constructor(deployment: string, holder: string | null) {
    super(
      `Another installation of the resources of "${deployment}" is running` +
        `${holder === null ? '' : ` (${holder})`}. Try again once it has finished.`,
    );
    this.name = 'ResourceInstallLockedError';
    this.deployment = deployment;
    this.holder = holder;
  }

  static is(error: unknown): error is ResourceInstallLockedError {
    return error instanceof ResourceInstallLockedError;
  }
}

/** Reports that an installation stopped after losing its lock. */
export class ResourceInstallLockLostError extends Error {
  constructor(deployment: string, options?: ErrorOptions) {
    super(
      `The installation of the resources of "${deployment}" lost its lock and stopped. ` +
        'Run it again to resume.',
      options,
    );
    this.name = 'ResourceInstallLockLostError';
  }

  static is(error: unknown): error is ResourceInstallLockLostError {
    return error instanceof ResourceInstallLockLostError;
  }
}

/** Reports a resource ledger format this version cannot read. */
export class LedgerFormatError extends Error {
  constructor(table: string, format: unknown, expected: number) {
    super(
      `The resource ledger for ${table} uses format ${String(format)}. This version reads format ${expected}. ` +
        'Drop the ledger objects, delete the ledger file, and publish again to reinstall them.',
    );
    this.name = 'LedgerFormatError';
  }

  static is(error: unknown): error is LedgerFormatError {
    return error instanceof LedgerFormatError;
  }
}

/** Reports planned rollup objects that the deployment ledger does not record. */
export class ResourceObjectConflictError extends Error {
  readonly objects: readonly string[];

  constructor(deployment: string, objects: readonly string[]) {
    super(
      `These ClickHouse objects are not recorded in this deployment's resource ledger: ${objects.join(', ')}. Another deployment named "${deployment}" on this ClickHouse may own them. Give each deployment its own \`deployment.name\`, or remove the objects if they are unused.`,
    );
    this.name = 'ResourceObjectConflictError';
    this.objects = objects;
  }

  static is(error: unknown): error is ResourceObjectConflictError {
    return error instanceof ResourceObjectConflictError;
  }
}

/** Reports an untyped stored column whose expression has no ClickHouse type. */
export class ResourceColumnTypeError extends Error {
  readonly resource: string;

  constructor(resource: string, table: string, expression: string) {
    super(
      `Resource "${resource}": ClickHouse gives no type for \`${expression}\` on ${table}; declare the column's \`type\`.`,
    );
    this.name = 'ResourceColumnTypeError';
    this.resource = resource;
  }

  static is(error: unknown): error is ResourceColumnTypeError {
    return error instanceof ResourceColumnTypeError;
  }
}

/** A refused declaration as {@link UnsupportedResourcesError} reports it. */
interface RefusedResource {
  resource: string;
  table: string;
  reason: string;
  /** See `ResourceRefusal.ownership`. */
  ownership: { owner: string } | null;
}

/** Reports declarations that prevent a complete resource installation. */
export class UnsupportedResourcesError extends Error {
  readonly refusals: readonly RefusedResource[];

  constructor(refusals: UnsupportedResourcesError['refusals']) {
    super(
      `The declared resources cannot be installed: ${refusals.map(({ resource, table, reason }) => `${resource} on ${table}: ${reason}`).join('; ')}`,
    );
    this.name = 'UnsupportedResourcesError';
    this.refusals = refusals;
  }

  static is(error: unknown): error is UnsupportedResourcesError {
    return error instanceof UnsupportedResourcesError;
  }
}

/**
 * Reports a plan with a managed `table` entry of a table that another
 * deployment owns. `refusals` holds every refusal of the plan. The operator
 * declares such a table with `managed: false`.
 */
export class TableOwnershipError extends UnsupportedResourcesError {
  /** The tables that other deployments own, each with its owner. */
  readonly tables: readonly { table: string; owner: string }[];

  constructor(refusals: UnsupportedResourcesError['refusals']) {
    super(refusals);
    this.name = 'TableOwnershipError';
    this.tables = refusals.flatMap(({ table, ownership }) =>
      ownership === null ? [] : [{ table, owner: ownership.owner }],
    );
  }

  static override is(error: unknown): error is TableOwnershipError {
    return error instanceof TableOwnershipError;
  }
}

/**
 * Returns an error for the plan's refusals, or `null` when there are none.
 * Uses {@link TableOwnershipError} for a managed `table` entry whose table
 * another deployment owns, and {@link UnsupportedResourcesError} for other
 * refusals.
 */
export function refusalError(
  refusals: UnsupportedResourcesError['refusals'],
): UnsupportedResourcesError | null {
  if (refusals.length === 0) {
    return null;
  }
  return refusals.some(({ ownership }) => ownership !== null)
    ? new TableOwnershipError(refusals)
    : new UnsupportedResourcesError(refusals);
}

/**
 * Reports a plan that adopts tables without an owner comment that the user
 * did not approve (`AdoptionApproval`).
 */
export class TableAdoptionRequiredError extends Error {
  /** The deployment that would own the tables. */
  readonly deployment: string;
  /** The unapproved tables, as `<database>.<name>`. */
  readonly tables: readonly string[];

  constructor(deployment: string, tables: readonly string[]) {
    super(
      `${tables.length === 1 ? `The table ${tables[0]} exists and has no owner comment.` : `The tables ${tables.join(', ')} exist and have no owner comments.`} Pass \`--adopt-tables\` to \`noemata init\`, \`noemata publish\`, or \`noemata upgrade\` to make the deployment "${deployment}" the owner, or set \`managed\` to \`false\` on the entry to read the table without changing it.`,
    );
    this.name = 'TableAdoptionRequiredError';
    this.deployment = deployment;
    this.tables = tables;
  }

  static is(error: unknown): error is TableAdoptionRequiredError {
    return error instanceof TableAdoptionRequiredError;
  }
}
