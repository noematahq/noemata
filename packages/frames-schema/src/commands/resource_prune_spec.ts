import type { CommandSpec } from '@noemata/commands/command.ts';
import { ts, type Schema } from '@noemata/tinyschema';

/** Options of `resource prune`. */
export interface ResourcePruneOptions {
  /** Reports planned retirements and drops and checks grants without changing resources. */
  dry_run?: boolean;
}

/** The schema of each {@link ResourcePruneOptions} field. */
export const RESOURCE_PRUNE_OPTION_FIELDS: {
  [K in keyof ResourcePruneOptions]-?: Schema<Exclude<ResourcePruneOptions[K], undefined>>;
} = {
  dry_run: ts.boolean(),
};

/** A rollup or accelerator that no declaration in the head revision names. */
export interface PrunedObject {
  /** `rollup`, `column`, `index`, or `projection`. */
  kind: string;
  /** The physical table the object belongs to. */
  table: string;
  name: string;
}

/** One step of the drops, such as `Drop the retired rollup table <name>`. */
export interface PruneStep {
  table: string;
  /** The declaration reference or table that the step changes. */
  resource: string;
  description: string;
}

/** The revision, retired objects, and drop steps from `resource prune`. */
export interface ResourcePruneResult {
  /** The head revision the prune planned against. */
  revision: string;
  retired: PrunedObject[];
  steps: PruneStep[];
  dry_run: boolean;
}

const prunedObjectSchema = ts.exact<PrunedObject>()(
  ts.robject({ kind: ts.string(), table: ts.string(), name: ts.string() }),
);

const pruneStepSchema = ts.exact<PruneStep>()(
  ts.robject({ table: ts.string(), resource: ts.string(), description: ts.string() }),
);

export const RESOURCE_PRUNE_SPEC: CommandSpec<
  readonly ['resource', 'prune'],
  ResourcePruneOptions,
  ResourcePruneResult
> = {
  name: ['resource', 'prune'],
  title: 'Prune resources',
  description:
    'Retire rollups and accelerators that the head revision no longer declares, then drop retired objects whose retention has passed.',
  help: () =>
    [
      'Usage: noemata resource prune [--dry-run]',
      '',
      'Reads the head revision and plans under the installation lock. Retires ledger-recorded rollups and `__nm_*` objects that no head declaration names. Drops retired objects after seven days. For each source table, drops materialized views, waits up to 60 seconds for current inserts, then drops rollup tables. Checks grants for all planned statements before changing resources.',
      '',
      'Options:',
      '  --dry-run  Print the plan and check the grants without changing resources.',
    ].join('\n'),
  options: ts.exact<ResourcePruneOptions>()(
    ts.object(RESOURCE_PRUNE_OPTION_FIELDS, { additionalProperties: false }),
  ),
  cli: { booleanFlags: { '--dry-run': 'dry_run' } },
  json: ts.exact<ResourcePruneResult>()(
    ts.robject({
      revision: ts.string(),
      retired: ts.array(prunedObjectSchema),
      steps: ts.array(pruneStepSchema),
      dry_run: ts.boolean(),
    }),
  ),
};
