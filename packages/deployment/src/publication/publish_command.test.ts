import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandAbortedError } from '@noemata/commands/command_errors.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import type { CommandIO } from '@noemata/commands/command_io.ts';
import { runPhasedCommand } from '@noemata/commands/command_phases.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import type {
  PublishOptions,
  PublishResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { PublicationResourcePlan } from '@noemata/specs/api/deployment/publication_plans.ts';
import type { PublishCommandOptions } from '@noemata/specs/commands/publication.ts';
import { publishCommand } from './publish_command.ts';

const RESOURCES: PublicationResourcePlan = {
  deployment: 'noemata',
  tables: [],
  retiring: [],
  refusals: [],
  notices: [],
  adoptions: [],
  releases: [],
};

const PLANNED: PublishResponse = {
  outcome: 'planned',
  served: { id: 'base', generation: 0 },
  changes: [{ path: '@frames/a.md', kind: 'modified' }],
  conflicts: [],
  behind: [],
  local: [],
  resources: RESOURCES,
  workflows: null,
  published: null,
  issues: [],
  required_version_bump: null,
};

const BUMP = { summary: 'Raise the required version', detail: 'Older instances stop.' };

const ADOPTION = {
  resource: 'tables.resources.json#events',
  table: 'default.events',
  replaced_comment: null,
};

/** The needs of a plan: whether it adopts `default.events`, and its required-version bump. */
interface Needs {
  adopts: boolean;
  bump: PublishResponse['required_version_bump'];
}

/** A deployment whose plan has `needs`, and whose plan returns `outcome`. Every request is recorded. */
function deployment(needs: Needs, outcome: PublishResponse['outcome'] = 'planned') {
  const requests: { operation: 'plan' | 'publish'; options: PublishOptions }[] = [];
  const response: PublishResponse = {
    ...PLANNED,
    outcome,
    resources: { ...RESOURCES, adoptions: needs.adopts ? [ADOPTION] : [] },
    required_version_bump: needs.bump,
  };
  return {
    requests,
    operations: {
      reads: {
        plan: async (options: PublishOptions) => {
          requests.push({ operation: 'plan', options });
          return response;
        },
      },
      writes: {
        publish: async (options: PublishOptions) => {
          requests.push({ operation: 'publish', options });
          return {
            ...response,
            outcome: 'published' as const,
            published: { id: 'next', generation: 1 },
          };
        },
      },
    },
  };
}

let lifetime: AbortController;
let asked: string[];
beforeEach(() => {
  lifetime = new AbortController();
  asked = [];
});
afterEach(() => lifetime.abort());

/** An interactive `io` that answers confirmations with `answers`, in order. */
function answering(answers: boolean[]): CommandIO {
  return {
    ...nonInteractive(),
    mode: 'interactive',
    confirm: async ({ message }) => {
      asked.push(message);
      return answers.shift()!;
    },
  };
}

function nonInteractive(): CommandIO {
  return createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, lifetime.signal);
}

function publish(
  args: PublishCommandOptions,
  io: CommandIO,
  target: ReturnType<typeof deployment>,
) {
  return runPhasedCommand(publishCommand, {
    args,
    io,
    signal: lifetime.signal,
    operations: target.operations,
    onCommit: null,
  });
}

const QUESTIONS = ['Make the deployment "noemata" the owner of default.events?', 'Publish anyway?'];

describe('publishCommand', () => {
  it('plans once with every approval, asks about the adoption and the bump, then publishes', async () => {
    const target = deployment({ adopts: true, bump: BUMP });

    const result = await publish({ message: 'Update' }, answering([true, true]), target);

    expect({ outcome: result.outcome, asked, requests: target.requests }).toEqual({
      outcome: 'published',
      asked: QUESTIONS,
      requests: [
        {
          operation: 'plan',
          options: {
            message: 'Update',
            validate: true,
            adopt_tables: true,
            bump_required_version: true,
            dry_run: true,
          },
        },
        {
          operation: 'publish',
          options: {
            message: 'Update',
            validate: true,
            adopt_tables: true,
            bump_required_version: true,
          },
        },
      ],
    });
  });

  it('approves from flags without asking and sends only the approvals the plan needs', async () => {
    const target = deployment({ adopts: true, bump: null });

    const result = await publish(
      { adopt_tables: true, bump_required_version: true, force: true },
      nonInteractive(),
      target,
    );

    expect(result.outcome).toBe('published');
    expect(target.requests.map(({ operation }) => operation)).toEqual(['plan', 'publish']);
    expect(target.requests.at(-1)?.options).toEqual({
      message: 'Publish',
      validate: false,
      adopt_tables: true,
      bump_required_version: false,
    });
  });

  it('asks in a dry run as a publication does, and ends with the plan', async () => {
    const target = deployment({ adopts: true, bump: BUMP });

    const dryRun = await publish({ dry_run: true }, answering([true, true]), target);

    expect({ outcome: dryRun.outcome, asked, requests: target.requests.length }).toEqual({
      outcome: 'planned',
      asked: QUESTIONS,
      requests: 1,
    });
  });

  it('fails a dry run without a terminal when an approval flag is missing', async () => {
    await expect(
      publish({ dry_run: true }, nonInteractive(), deployment({ adopts: true, bump: null })),
    ).rejects.toThrow(
      new CommandAbortedError(
        'The publication makes the deployment "noemata" the owner of default.events, which have no owner comment. Pass --adopt-tables to approve. Nothing was published.',
      ),
    );
    await expect(
      publish({ dry_run: true }, nonInteractive(), deployment({ adopts: false, bump: BUMP })),
    ).rejects.toThrow(CommandAbortedError);
    const approved = await publish(
      { dry_run: true, adopt_tables: true, bump_required_version: true },
      nonInteractive(),
      deployment({ adopts: true, bump: BUMP }),
    );
    expect(approved.outcome).toBe('planned');
  });

  it('ends a conflicted plan with the plan, without asking or publishing', async () => {
    const target = deployment({ adopts: true, bump: BUMP }, 'conflicted');

    const conflicted = await publish({}, answering([]), target);

    expect({ outcome: conflicted.outcome, asked, requests: target.requests.length }).toEqual({
      outcome: 'conflicted',
      asked: [],
      requests: 1,
    });
  });

  it('fails without publishing when the user declines an adoption or the bump', async () => {
    const declinedAdoption = deployment({ adopts: true, bump: null });
    const declinedBump = deployment({ adopts: true, bump: BUMP });

    await expect(publish({}, answering([false]), declinedAdoption)).rejects.toThrow(
      CommandFailedError,
    );
    await expect(publish({}, answering([true, false]), declinedBump)).rejects.toThrow(
      new CommandFailedError(
        'Raise the required version. Older instances stop. Nothing was published.',
      ),
    );
    expect(
      [...declinedAdoption.requests, ...declinedBump.requests].map(({ operation }) => operation),
    ).toEqual(['plan', 'plan']);
  });
});
