import { ts, type Definition } from '@noemata/tinyschema';
import type { CommandArguments } from '../../../../commands/command_arguments.ts';
import type {
  ConnectorCreateOptions,
  ResourceCreateOptions,
  SecretCreateOptions,
  WorkflowCreateOptions,
} from '../../../../commands/create_specs.ts';
import type { EnabledOptions } from '../../../../commands/enabled_specs.ts';
import {
  expressibleCreateEntryOptionsSchema,
  expressibleSecretCreateOptionsSchema,
  expressibleWorkflowCreateOptionsSchema,
} from '../../../../commands/expressible_create_options.ts';
import { expressibleEnabledOptionsSchema } from '../../../../commands/expressible_enabled_options.ts';
import { expressibleListOptionsSchema } from '../../../../commands/expressible_list_options.ts';
import { expressibleResourceAnalyzeOptionsSchema } from '../../../../commands/expressible_resource_analyze_options.ts';
import type { ResourceAnalyzeOptions } from '../../../../commands/resource_analyze_spec.ts';
import { expressibleResourcePruneOptionsSchema } from '../../../../commands/expressible_resource_prune_options.ts';
import type { ResourcePruneOptions } from '../../../../commands/resource_prune_spec.ts';
import { expressibleSecretSetOptionsSchema } from '../../../../commands/expressible_secret_set_options.ts';
import type { SecretSetOptions } from '../../../../commands/secret_set_spec.ts';
import type { ListOptions } from '../../../../commands/list_specs.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Runs one command from an input object with a single command key. Commands
 * list, enable, disable, or create workflows, resources, and connectors;
 * analyze which resource declarations answer recorded plan demand; prune
 * retired resources, which only workflow runs can do; create
 * secret declarations; or store secret values. Each option can be a literal
 * or an expression. Options whose expressions resolve to `undefined` are
 * omitted. When an option resolves to a table, the command receives its rows
 * as objects, with 64-bit integer cells converted to numbers. The `demands`
 * and `executions` options of `resource/analyze` accept query results this
 * way.
 *
 * Starts the command once with the first resolved options. `resource/list`
 * resolves to a table of resources with the columns of `@expr/from_resources`
 * when the command finishes. Other commands emit their events in a table with
 * `Time`, `Kind`, `Message`, and `Progress` columns. `Kind` is `log`,
 * `progress`, or `outcome`. A failed command fails the expression.
 *
 * The `progress` option takes a writable binding, such as
 * `@expr/context_state`, and is not passed to the command. `@expr/command`
 * writes a table with `Time`, `ID`, `Message`, `Current`, `Total`, `Progress`,
 * and `Done` columns to the binding. The table starts empty and keeps one row
 * per indicator, updating that row when the indicator starts, updates, or
 * stops.
 *
 * @example
 * ```json
 * { "@expr/command": { "workflow/disable": { "ref": "@frames/a.workflows.json#nightly" } } }
 * ```
 */
export type ExprCommandInput =
  | { 'workflow/list': CommandArguments<ListOptions> }
  | { 'resource/list': CommandArguments<ListOptions> }
  | { 'resource/analyze': CommandArguments<ResourceAnalyzeOptions> }
  | { 'resource/prune': CommandArguments<ResourcePruneOptions> }
  | { 'connector/list': CommandArguments<ListOptions> }
  | { 'workflow/enable': CommandArguments<EnabledOptions> }
  | { 'workflow/disable': CommandArguments<EnabledOptions> }
  | { 'resource/enable': CommandArguments<EnabledOptions> }
  | { 'resource/disable': CommandArguments<EnabledOptions> }
  | { 'connector/enable': CommandArguments<EnabledOptions> }
  | { 'connector/disable': CommandArguments<EnabledOptions> }
  | { 'workflow/create': CommandArguments<WorkflowCreateOptions> }
  | { 'resource/create': CommandArguments<ResourceCreateOptions> }
  | { 'connector/create': CommandArguments<ConnectorCreateOptions> }
  | { 'secret/create': CommandArguments<SecretCreateOptions> }
  | { 'secret/set': CommandArguments<SecretSetOptions> };

export type ExprCommand = { '@expr/command': ExprCommandInput };

const exprCommandInputSchema: Definition<ExprCommandInput> = blocksDocument.def(
  'ExprCommandInput',
  ts.taggedUnion([
    blocksDocument.def(
      'ExprCommandWorkflowList',
      ts.robject({ 'workflow/list': expressibleListOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandResourceList',
      ts.robject({ 'resource/list': expressibleListOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandResourceAnalyze',
      ts.robject({ 'resource/analyze': expressibleResourceAnalyzeOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandResourcePrune',
      ts.robject({ 'resource/prune': expressibleResourcePruneOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandConnectorList',
      ts.robject({ 'connector/list': expressibleListOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandWorkflowEnable',
      ts.robject({ 'workflow/enable': expressibleEnabledOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandWorkflowDisable',
      ts.robject({ 'workflow/disable': expressibleEnabledOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandResourceEnable',
      ts.robject({ 'resource/enable': expressibleEnabledOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandResourceDisable',
      ts.robject({ 'resource/disable': expressibleEnabledOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandConnectorEnable',
      ts.robject({ 'connector/enable': expressibleEnabledOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandConnectorDisable',
      ts.robject({ 'connector/disable': expressibleEnabledOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandWorkflowCreate',
      ts.robject({ 'workflow/create': expressibleWorkflowCreateOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandResourceCreate',
      ts.robject({ 'resource/create': expressibleCreateEntryOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandConnectorCreate',
      ts.robject({ 'connector/create': expressibleCreateEntryOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandSecretCreate',
      ts.robject({ 'secret/create': expressibleSecretCreateOptionsSchema }),
    ),
    blocksDocument.def(
      'ExprCommandSecretSet',
      ts.robject({ 'secret/set': expressibleSecretSetOptionsSchema }),
    ),
  ]),
);

export const exprCommandSchema = ts.exact<ExprCommand>()(
  blocksDocument.def('ExprCommand', ts.robject({ '@expr/command': exprCommandInputSchema })),
);
