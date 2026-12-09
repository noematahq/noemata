import type { CommandSpec } from '@noemata/commands/command.ts';
import { publishResponseSchema } from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { PublishResponse } from '@noemata/specs/api/deployment/deployment_specs.ts';
import {
  PUBLISH_COMMAND_FLAGS,
  PUBLISH_COMMAND_OPTION_HELP,
  type PublishCommandOptions,
} from '@noemata/specs/commands/publication.ts';
import { ts } from '@noemata/tinyschema';

/** The options accepted by the CLI `publish` command. */
export interface CLIPublishOptions extends PublishCommandOptions {
  /** Prints file changes, diagnostic logs, and every resource installation step. */
  verbose?: boolean;
}

/**
 * `publish` in the CLI. It runs the shared command on the checkout and adds
 * `--verbose`. `--restore-head` is a separate entry point (`runRestoreHead`).
 */
export const CLI_PUBLISH_SPEC: CommandSpec<'publish', CLIPublishOptions, PublishResponse> = {
  name: 'publish',
  title: 'Publish the working directory',
  description: 'Plan and publish the working directory as the next revision.',
  help: () =>
    [
      'Usage: noemata publish [--project <path>] [options]',
      '       noemata publish --restore-head <id> [--dry-run] [--verbose]',
      '',
      'Plans and validates the working directory, then asks for approval to adopt tables or raise the required Noemata version. After all required approvals, it publishes the draft as the next revision. An unchanged working directory resumes resource installation. Resolve conflicts with `noemata resolve` before publishing. Publication replaces the head only if it still matches the head used to make the plan.',
      '',
      'Options:',
      ...PUBLISH_COMMAND_OPTION_HELP,
      '  --verbose                 Print file changes, diagnostic logs, and every resource installation step.',
      '  --restore-head <id>       Restore a missing head to this stored revision and resume its resource installation without publishing draft files or creating a revision. Refuses to replace a different existing head. Supports --dry-run.',
    ].join('\n'),
  options: ts.exact<CLIPublishOptions>()(
    ts.object(
      {
        message: ts.string(),
        dry_run: ts.boolean(),
        bump_required_version: ts.boolean(),
        adopt_tables: ts.boolean(),
        force: ts.boolean(),
        verbose: ts.boolean(),
      },
      { required: [], additionalProperties: false },
    ),
  ),
  cli: {
    valueFlags: PUBLISH_COMMAND_FLAGS.valueFlags,
    booleanFlags: { ...PUBLISH_COMMAND_FLAGS.booleanFlags, '--verbose': 'verbose' },
  },
  json: publishResponseSchema,
};
