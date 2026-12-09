import type { CommandDescriptor } from '@noemata/commands/command.ts';
import { commandKey, type CommandKey } from '@noemata/commands/command_name.ts';
import {
  CONNECTOR_CREATE_SPEC,
  RESOURCE_CREATE_SPEC,
  SECRET_CREATE_SPEC,
  WORKFLOW_CREATE_SPEC,
} from '../../../../commands/create_specs.ts';
import {
  CONNECTOR_DISABLE_SPEC,
  CONNECTOR_ENABLE_SPEC,
  RESOURCE_DISABLE_SPEC,
  RESOURCE_ENABLE_SPEC,
  WORKFLOW_DISABLE_SPEC,
  WORKFLOW_ENABLE_SPEC,
} from '../../../../commands/enabled_specs.ts';
import {
  CONNECTOR_LIST_SPEC,
  RESOURCE_LIST_SPEC,
  WORKFLOW_LIST_SPEC,
} from '../../../../commands/list_specs.ts';
import { RESOURCE_ANALYZE_SPEC } from '../../../../commands/resource_analyze_spec.ts';
import { RESOURCE_PRUNE_SPEC } from '../../../../commands/resource_prune_spec.ts';
import { SECRET_SET_SPEC } from '../../../../commands/secret_set_spec.ts';
import type { ExprCommandInput } from './command_schema.ts';

type KeysOf<T> = T extends unknown ? keyof T : never;

/** The command keys that `@expr/command` accepts, such as `resource/list`. */
export type ExprCommandKey = KeysOf<ExprCommandInput>;

const SPECS = [
  WORKFLOW_LIST_SPEC,
  RESOURCE_LIST_SPEC,
  RESOURCE_ANALYZE_SPEC,
  RESOURCE_PRUNE_SPEC,
  CONNECTOR_LIST_SPEC,
  WORKFLOW_ENABLE_SPEC,
  WORKFLOW_DISABLE_SPEC,
  RESOURCE_ENABLE_SPEC,
  RESOURCE_DISABLE_SPEC,
  CONNECTOR_ENABLE_SPEC,
  CONNECTOR_DISABLE_SPEC,
  WORKFLOW_CREATE_SPEC,
  RESOURCE_CREATE_SPEC,
  CONNECTOR_CREATE_SPEC,
  SECRET_CREATE_SPEC,
  SECRET_SET_SPEC,
] as const;

type ExprCommandSpecs = {
  [S in (typeof SPECS)[number] as CommandKey<S['name']>]: S;
};

/** The spec of each command that `@expr/command` runs, keyed by command key. */
// `Object.fromEntries` returns a record with string keys; each key is `commandKey` of its spec's name.
export const EXPR_COMMAND_SPECS = Object.fromEntries(
  SPECS.map((spec) => [commandKey(spec.name), spec]),
) as ExprCommandSpecs satisfies Record<ExprCommandKey, CommandDescriptor>;
