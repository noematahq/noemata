import type {
  CommandLineReport,
  CommandLineReporters,
} from '@noemata/command-line/command_line_report.ts';
import { reportCommandGroup } from '@noemata/command-line/command_group.ts';
import {
  previewReport,
  statusReport,
} from '@noemata/deployment/publication/publication_response.ts';
import type { CatalogFileRow } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type {
  CreateResult,
  SecretCreateResult,
} from '@noemata/frames-schema/commands/create_specs.ts';
import type {
  EnabledOptions,
  EnabledResult,
} from '@noemata/frames-schema/commands/enabled_specs.ts';
import type { ListResult } from '@noemata/frames-schema/commands/list_specs.ts';
import type {
  ResourceAnalyzeOptions,
  ResourceAnalyzeResult,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import type { PublishResponse } from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { PublishCommandOptions } from '@noemata/specs/commands/publication.ts';
import { counted } from '@noemata/std/counted.ts';
import { describeChanges } from '../publish/describe_change.ts';
import type { CLICommandTypes } from './registered_commands.ts';

/** Reports a list command: the listed count, and exit code `1` when any row has an `Error`. */
function reportList(noun: string) {
  return ({ result }: { result: ListResult<CatalogFileRow> }): CommandLineReport => {
    const failed = result.entries.filter((row) => row.Error !== null).length;
    const found = counted(result.entries.length - failed, noun);
    return {
      summary:
        failed === 0
          ? `Found ${found}.`
          : `Found ${found}. ${counted(failed, 'row has', 'rows have')} errors.`,
      exitCode: failed === 0 ? 0 : 1,
    };
  };
}

/** States when a change or entry takes effect, e.g. `The change applies on publish.` */
function appliesSentence(subject: 'change' | 'entry', applies: 'now' | 'on_publish'): string {
  return `The ${subject} applies ${applies === 'now' ? 'now' : 'on publish'}.`;
}

/** Reports whether an enable or disable command changed the entry. */
function reportEnabled(enabled: boolean) {
  return ({ args, result }: { args: EnabledOptions; result: EnabledResult }): CommandLineReport => {
    if (!result.changed) {
      return {
        summary: `"${args.ref}" is already ${enabled ? 'enabled' : 'disabled'}.`,
        exitCode: 0,
      };
    }
    return {
      summary: `${enabled ? 'Enabled' : 'Disabled'} "${args.ref}" in "${result.path}". ${appliesSentence('change', result.applies)}`,
      exitCode: 0,
    };
  };
}

/** Reports a workflow, resource, or connector create command. */
function reportCreate({ result }: { result: CreateResult }): CommandLineReport {
  const { name, path } = result;
  if (!result.written) {
    return {
      summary: `Would add "${name}" to "${path}":\n${JSON.stringify(result.entry, null, 2)}`,
      exitCode: 0,
    };
  }
  const created = result.created_file ? ', which the command created' : '';
  const effect = appliesSentence('entry', result.applies);
  return { summary: `Added "${name}" to "${path}"${created}. ${effect}`, exitCode: 0 };
}

/** Reports `secret create`; a written managed declaration names the command that stores its value. */
function reportSecretCreate({ result }: { result: SecretCreateResult }): CommandLineReport {
  const { path, declaration } = result;
  if (!result.written) {
    return {
      summary: `Would write "${path}":\n${JSON.stringify(declaration, null, 2)}`,
      exitCode: 0,
    };
  }
  const next =
    'managed' in declaration.source ? ` Store its value with \`noemata secret set ${path}\`.` : '';
  return { summary: `Wrote "${path}".${next}`, exitCode: 0 };
}

/**
 * Reports `resource analyze`. With `by: 'consumer'`, lists pages and workflows
 * by server time and names the declarations that answer their plans.
 * Otherwise, lists declarations that answer or skip at least one plan, ordered
 * by answered server time and ref. Both tables report the number of other
 * declarations and list executions that were not analyzed.
 */
export function reportAnalyze({
  args,
  result,
}: {
  args: ResourceAnalyzeOptions;
  result: ResourceAnalyzeResult;
}): CommandLineReport {
  const notAnalyzed = result.not_analyzed.map(
    ({ reason, plans, executions, server_ms }) =>
      `Not analyzed (${reason}): ${counted(plans, 'plan')}, ${counted(executions, 'execution')}, ${Math.round(server_ms)} server ms.`,
  );
  return {
    summary: [
      ...(args.by === 'consumer' ? consumerTable(result) : declarationTable(result)),
      ...notAnalyzed,
      ...(result.unbound_placeholder_plans === 0
        ? []
        : [
            `${counted(result.unbound_placeholder_plans, 'analyzed plan')} read a placeholder without a value, such as a page filter; the outcome does not depend on its value.`,
          ]),
      ...(result.levels_without_view_table === 0
        ? []
        : [
            `${counted(result.levels_without_view_table, 'level')} compiled without the view table its record names; each declaration compiled over its own view table, which routing may not reach from the level.`,
          ]),
      `Analyzed ${counted(result.declarations.length, 'declaration')} over ${counted(result.totals.executions, 'execution')}. Costs are those of whole statements, an upper bound on what a declaration saves.`,
    ].join('\n'),
    exitCode: 0,
  };
}

/**
 * Reports the publish outcome. Conflicted and invalid outcomes exit with code `1`.
 */
export function reportPublish({
  args,
  result,
}: {
  args: PublishCommandOptions;
  result: PublishResponse;
}): CommandLineReport {
  const { outcome, changes, served, published } = result;
  // A schema-only revision can advance the deployment's required schema version.
  const summary =
    changes.length === 0 ? 'no file changes; the schema version changes' : describeChanges(changes);
  if (outcome === 'conflicted') {
    return {
      summary:
        'Resolve the conflicts with `noemata resolve`, then publish again. Nothing was published.',
      exitCode: 1,
    };
  }
  if (outcome === 'invalid') {
    return { summary: 'Validation failed. Nothing was published.', exitCode: 1 };
  }
  if (outcome === 'unchanged') {
    return {
      summary:
        args.dry_run === true
          ? 'Dry run: the revision would change nothing.'
          : `Nothing to publish: the working directory matches revision ${served.id}.`,
      exitCode: 0,
    };
  }
  if (published === null) {
    return { summary: `Dry run: ${summary}. Nothing was published.`, exitCode: 0 };
  }
  return {
    summary: `Published revision ${published.id} (generation ${published.generation}): ${summary}.`,
    exitCode: 0,
  };
}

/** The lines of the declaration table of `resource analyze` and the count of the other declarations. */
function declarationTable(result: ResourceAnalyzeResult): string[] {
  const read = result.declarations
    .filter((row) => row.answered.length > 0 || row.skipped.length > 0)
    .sort(
      (a, b) =>
        b.answered_totals.server_ms - a.answered_totals.server_ms || a.ref.localeCompare(b.ref),
    );
  const unread = result.declarations.length - read.length;
  return [
    ...table(
      ['Declaration', 'Kind', 'State', 'Plans', 'Executions', 'Server ms', 'Read bytes', 'Skipped'],
      read.map((row) => [
        row.ref,
        row.kind,
        row.enabled ? 'enabled' : 'disabled',
        String(row.answered.length),
        String(row.answered_totals.executions),
        String(Math.round(row.answered_totals.server_ms)),
        String(row.answered_totals.read_bytes),
        row.skipped.map(({ code, plans }) => `${code} ${plans}`).join(', '),
      ]),
    ),
    ...(unread === 0
      ? []
      : [`No analyzed plan reads the table of ${counted(unread, 'other declaration')}.`]),
  ];
}

/** The lines of the consumer table of `resource analyze`, in the order of the result. */
function consumerTable(result: ResourceAnalyzeResult): string[] {
  return table(
    ['Consumer', 'Kind', 'Executions', 'Server ms', 'Answered by'],
    result.consumers.map(({ consumer, totals, declarations }) => [
      'page' in consumer ? consumer.page.frame_id : consumer.workflow.ref,
      'page' in consumer ? 'page' : 'workflow',
      String(totals.executions),
      String(Math.round(totals.server_ms)),
      declarations
        .map(({ ref, server_ms }) => `${ref} (${Math.round(server_ms)} server ms)`)
        .join(', '),
    ]),
  );
}

/** `rows` under `header` in columns padded to their widest cell; no lines without rows. */
function table(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  if (rows.length === 0) {
    return [];
  }
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]!.length)),
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column]!))
      .join('  ')
      .trimEnd();
  return [line(header), ...rows.map(line)];
}

/** The summary line and exit code of each command in the CLI registry. */
export const COMMAND_REPORTS: CommandLineReporters<CLICommandTypes> = {
  'workflow/list': reportList('workflow'),
  'resource/list': reportList('resource'),
  'resource/analyze': reportAnalyze,
  'connector/list': reportList('connector'),
  'secret/list': reportList('secret'),
  status: ({ result }) => statusReport(result),
  publish: reportPublish,
  'publish/preview': ({ result }) => previewReport(result),
  'workflow/enable': reportEnabled(true),
  'workflow/disable': reportEnabled(false),
  'resource/enable': reportEnabled(true),
  'resource/disable': reportEnabled(false),
  'connector/enable': reportEnabled(true),
  'connector/disable': reportEnabled(false),
  'workflow/create': reportCreate,
  'resource/create': reportCreate,
  'connector/create': reportCreate,
  'secret/create': reportSecretCreate,
  workflow: reportCommandGroup,
};
