import { ts } from '@noemata/tinyschema';

/** Resource operations grouped by physical table, with their execution phase. */
export interface PublicationResourcePlan {
  /** The deployment that installs the resources and becomes owner of adopted tables. */
  deployment: string;
  tables: {
    table: string;
    steps: {
      resource: string;
      kind: 'metadata' | 'cutover' | 'mutation' | 'backfill' | 'ledger' | 'drain' | 'swap';
      description: string;
      phase: 'install' | 'activate' | 'converge';
      grants: { privilege: string; table: string }[];
    }[];
  }[];
  retiring: { kind: 'rollup' | 'column' | 'index' | 'projection'; table: string; name: string }[];
  refusals: { resource: string; table: string; reason: string }[];
  /** Differences between `table` entries and the database catalog that publication leaves unchanged. */
  notices: PublicationTableNotice[];
  /** Existing tables without an owner comment that the publication makes this deployment own. */
  adoptions: PublicationTableAdoption[];
  /** Tables whose owner comment the publication clears once the revision is served. */
  releases: PublicationTableRelease[];
}

/** A difference between the `table` entry `resource` and the catalog's `table`. */
export interface PublicationTableNotice {
  /** The entry as `<path>#<key>`. */
  resource: string;
  /** The table as `<database>.<name>`. */
  table: string;
  message: string;
}

/** An existing table without an owner comment that the deployment becomes the owner of. */
export interface PublicationTableAdoption {
  /** The `table` entry as `<path>#<key>`. */
  resource: string;
  /** The table as `<database>.<name>`. */
  table: string;
  /** The table comment that the owner comment replaces; `null` for an empty comment. */
  replaced_comment: string | null;
}

/** A table that stops being managed by the deployment. */
export interface PublicationTableRelease {
  /** The table as `<database>.<name>`. */
  table: string;
  description: string;
}

/**
 * The comparison of the proposed revision's enabled `table` entries with the
 * database catalog, including the statements publication plans to run.
 */
export interface PublicationTablesPlan {
  /** Entries that stop a publication before any statement runs. */
  refusals: { resource: string; table: string; reason: string }[];
  notices: PublicationTableNotice[];
  /** The statements a publication runs for managed entries, in order. */
  steps: { resource: string; table: string; description: string }[];
  /** Tables that a publication adopts after approval. Their steps start by setting the owner comment. */
  adoptions: PublicationTableAdoption[];
  releases: PublicationTableRelease[];
}

/** A shared workflow whose resolved definition differs between the served and proposed revisions. */
export interface PublicationWorkflowChange {
  /** The workflow's ref: `<path>#<name>`. */
  ref: string;
  /** The file that declares the workflow. */
  path: string;
  /** The workflow's name in the file. */
  name: string;
  /** The workflow title from the proposed revision, or from the served revision when deleted. */
  title: string;
  kind: 'added' | 'modified' | 'deleted';
  /**
   * Whether publication makes the workflow eligible for scheduling (`enabled`),
   * removes that eligibility (`disabled`), or leaves eligibility unchanged (`null`).
   * A workflow with `enabled: false` or `schedule: false` is ineligible.
   */
  scheduling: 'enabled' | 'disabled' | null;
  /**
   * Counts firing alert instances affected by a retirement change. `firing`
   * counts instances with retirement context; `left_open` counts instances
   * without that context. `null` when the change leaves no instance firing or
   * the publication did not read the deployment's workflow state.
   */
  retires: PublicationAlertRetirement | null;
}

export interface PublicationAlertRetirement {
  reason: 'version' | 'disabled' | 'deleted';
  firing: number;
  left_open: number;
}

/**
 * Workflow definition changes and scheduling eligibility changes. The plan does
 * not include scheduler configuration.
 */
export interface PublicationWorkflowPlan {
  /** Workflows with changed resolved definitions, sorted by ref. */
  changes: PublicationWorkflowChange[];
  /** A nonempty list means the comparison is unavailable; `changes` is empty. */
  issues: { revision: 'served' | 'proposed'; path: string; message: string }[];
}

const refusalsSchema = ts.array(
  ts.robject({ resource: ts.string(), table: ts.string(), reason: ts.string() }),
);

const noticesSchema = ts.array(
  ts.robject({ resource: ts.string(), table: ts.string(), message: ts.string() }),
);

const releasesSchema = ts.array(ts.robject({ table: ts.string(), description: ts.string() }));

const adoptionsSchema = ts.array(
  ts.robject({
    resource: ts.string(),
    table: ts.string(),
    replaced_comment: ts.oneOf([ts.string(), ts.null()]),
  }),
);

export const publicationResourcePlanSchema = ts.exact<PublicationResourcePlan>()(
  ts.robject({
    deployment: ts.string(),
    tables: ts.array(
      ts.robject({
        table: ts.string(),
        steps: ts.array(
          ts.robject({
            resource: ts.string(),
            kind: ts.string({
              enum: ts.enum(
                'metadata',
                'cutover',
                'mutation',
                'backfill',
                'ledger',
                'drain',
                'swap',
              ),
            }),
            description: ts.string(),
            phase: ts.string({ enum: ts.enum('install', 'activate', 'converge') }),
            grants: ts.array(ts.robject({ privilege: ts.string(), table: ts.string() })),
          }),
        ),
      }),
    ),
    retiring: ts.array(
      ts.robject({
        kind: ts.string({ enum: ts.enum('rollup', 'column', 'index', 'projection') }),
        table: ts.string(),
        name: ts.string(),
      }),
    ),
    refusals: refusalsSchema,
    notices: noticesSchema,
    adoptions: adoptionsSchema,
    releases: releasesSchema,
  }),
);

export const publicationTablesPlanSchema = ts.exact<PublicationTablesPlan>()(
  ts.robject({
    refusals: refusalsSchema,
    notices: noticesSchema,
    steps: ts.array(
      ts.robject({ resource: ts.string(), table: ts.string(), description: ts.string() }),
    ),
    adoptions: adoptionsSchema,
    releases: releasesSchema,
  }),
);

export const publicationWorkflowPlanSchema = ts.exact<PublicationWorkflowPlan>()(
  ts.robject({
    changes: ts.array(
      ts.robject({
        ref: ts.string(),
        path: ts.string(),
        name: ts.string(),
        title: ts.string(),
        kind: ts.string({ enum: ts.enum('added', 'modified', 'deleted') }),
        scheduling: ts.oneOf([ts.string({ enum: ts.enum('enabled', 'disabled') }), ts.null()]),
        retires: ts.oneOf([
          ts.robject({
            reason: ts.string({ enum: ts.enum('version', 'disabled', 'deleted') }),
            firing: ts.number(),
            left_open: ts.number(),
          }),
          ts.null(),
        ]),
      }),
    ),
    issues: ts.array(
      ts.robject({
        revision: ts.string({ enum: ts.enum('served', 'proposed') }),
        path: ts.string(),
        message: ts.string(),
      }),
    ),
  }),
);
