import type { CommandSpec } from '@noemata/commands/command.ts';
import { ts } from '@noemata/tinyschema';
import {
  draftStatusResponseSchema,
  previewOptionsSchema,
  previewResponseSchema,
  publishResponseSchema,
  type DraftStatusResponse,
  type PreviewOptions,
  type PreviewResponse,
  type PublishResponse,
} from '../api/deployment/deployment_specs.ts';

/** Options accepted by `publish`. */
export interface PublishCommandOptions {
  /** The message recorded on the revision. The default is `Publish`. */
  message?: string;
  /** Plans and validates the revision, resources, and workflow changes without publishing. */
  dry_run?: boolean;
  /** Allows the publication to raise the deployment's required Noemata version without asking. */
  bump_required_version?: boolean;
  /** Approves making the deployment the owner of existing tables without an owner comment, without asking. */
  adopt_tables?: boolean;
  /** Publishes without validating the frames. The revision keeps the served schema version. */
  force?: boolean;
}

/** The flags of {@link PublishCommandOptions}. */
export const PUBLISH_COMMAND_FLAGS = {
  valueFlags: { '--message': 'message', '-m': 'message' },
  booleanFlags: {
    '--dry-run': 'dry_run',
    '--bump-required-version': 'bump_required_version',
    '--adopt-tables': 'adopt_tables',
    '--force': 'force',
  },
} as const;

/** The option lines of the help of `publish`. */
export const PUBLISH_COMMAND_OPTION_HELP = [
  '  --message <text>          The message recorded on the revision (defaults to "Publish").',
  '  --dry-run                 Plan and validate the revision and its resource and workflow changes, without publishing.',
  "  --bump-required-version   Raise the deployment's required Noemata version without asking.",
  '  --adopt-tables            Approve making the deployment the owner of existing tables without an owner comment, without asking.',
  '  --force                   Publish without validating the frames. The revision keeps the served schema version.',
];

export const PUBLISH_SPEC: CommandSpec<'publish', PublishCommandOptions, PublishResponse> = {
  name: 'publish',
  title: 'Publish draft',
  description: 'Publish the saved draft as the next deployment revision.',
  help: () =>
    [
      'Usage: noemata publish [options]',
      '',
      'Plans and validates the saved draft, then asks for approval to adopt tables or raise the required Noemata version. After all required approvals, it publishes the draft as the next revision. Resolve conflicts with `noemata resolve` before publishing. Local files and unsaved browser buffers are excluded.',
      '',
      'Options:',
      ...PUBLISH_COMMAND_OPTION_HELP,
    ].join('\n'),
  options: ts.exact<PublishCommandOptions>()(
    ts.object(
      {
        message: ts.string(),
        dry_run: ts.boolean(),
        bump_required_version: ts.boolean(),
        adopt_tables: ts.boolean(),
        force: ts.boolean(),
      },
      { required: [], additionalProperties: false },
    ),
  ),
  cli: PUBLISH_COMMAND_FLAGS,
  json: publishResponseSchema,
};

export const PREVIEW_PUBLICATION_SPEC: CommandSpec<
  readonly ['publish', 'preview'],
  PreviewOptions,
  PreviewResponse
> = {
  name: ['publish', 'preview'],
  title: 'Preview publication',
  description:
    'Compare the definitions of workflows, resources, connectors, and secrets in the saved draft with the served revision, and validate the draft.',
  help: () =>
    "Usage: noemata publish preview [options]\n\nLists the file changes, workflows, resources, connectors, and secrets whose definitions the draft adds, modifies, or deletes. It also lists validation findings for the compared files. A preview fails when the draft has conflicts or a changed JSON file does not parse. It does not write files or install resources.\n\nOptions:\n  --changed          Compare and validate only the files that the draft's changes affect.\n  --no-validate      Do not validate the draft.\n  --kind <kind>      Compare only workflows, resources, connectors, or secrets. Repeat to add kinds.\n  --path <glob>      Compare objects in files matching the glob. Repeat to add patterns; prefix with ! to exclude.\n  --owner <route>    Compare objects in files hosted by the frame.\n  --subtree          With --owner, also compare files hosted by routes below it.\n  --imports          With --owner, also compare files hosted by routes below it and by the frames whose views they import.",
  options: previewOptionsSchema,
  cli: {
    listFlags: { '--kind': 'kinds', '--path': 'paths' },
    valueFlags: { '--owner': 'owner' },
    booleanFlags: { '--changed': 'changed', '--subtree': 'subtree', '--imports': 'imports' },
    negatedFlags: { '--no-validate': 'validate' },
  },
  json: previewResponseSchema,
};

/** Options accepted by `status`. */
export type StatusOptions = Record<never, never>;

export const STATUS_SPEC: CommandSpec<'status', StatusOptions, DraftStatusResponse> = {
  name: 'status',
  title: 'Draft status',
  description:
    'List the files the saved draft changes and the files that conflict with the latest revision.',
  help: () =>
    "Usage: noemata status\n\nLists the files a publication of the saved draft would add, modify, or delete, the files that changed in both the draft and the latest revision since the draft's base, and the local files a publication leaves out. Reports the bump a publication makes to the required Noemata version. The command fails when the draft has conflicts; resolve them with `noemata resolve`.",
  options: ts.exact<StatusOptions>()(ts.object({}, { required: [], additionalProperties: false })),
  json: draftStatusResponseSchema,
};
