import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import type { CommandIO } from '@noemata/commands/command_io.ts';
import type { PhasedCommand } from '@noemata/commands/command_phases.ts';
import type {
  PublishOptions,
  PublishResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { PublishCommandOptions } from '@noemata/specs/commands/publication.ts';
import { adoptionQuestion } from './adoption_question.ts';

/** The read operation of `publish`: a dry run of the publication with `options`. */
export interface PublicationReads {
  plan(options: PublishOptions, signal: AbortSignal): Promise<PublishResponse>;
}

/** The write operation of `publish`: the publication with `options`. */
export interface PublicationWrites {
  publish(options: PublishOptions, signal: AbortSignal): Promise<PublishResponse>;
}

/**
 * Plans and validates the publication once, with a dry run that grants every
 * approval. Returns conflicted and invalid plans without publishing. Asks
 * before adopting the tables the plan adopts and before raising the required
 * Noemata version, unless `adopt_tables` or `bump_required_version` approves
 * it; a declined approval fails the command, in a dry run too. A dry run then
 * returns the plan, and a publication publishes with the given approvals.
 */
export const publishCommand: PhasedCommand<
  PublishCommandOptions,
  PublicationReads,
  PublicationWrites,
  PublishResponse
> = async ({ args, io, signal, reads }) => {
  const message = args.message ?? 'Publish';
  const validate = !(args.force ?? false);
  const plan = await planned(
    { message, validate, adopt_tables: true, bump_required_version: true },
    io,
    reads,
    signal,
  );
  if (plan.outcome === 'conflicted' || plan.outcome === 'invalid') {
    return { result: plan };
  }
  const resources = plan.resources;
  const adopts = resources !== null && resources.adoptions.length > 0;
  if (adopts && args.adopt_tables !== true) {
    const tables = resources.adoptions.map(({ table }) => table);
    await approve(io, {
      question: adoptionQuestion(resources.deployment, tables),
      refused: `The publication makes the deployment "${resources.deployment}" the owner of ${tables.join(', ')}, which have no owner comment.`,
      flag: '--adopt-tables',
    });
  }
  const bump = plan.required_version_bump;
  if (bump !== null && args.bump_required_version !== true) {
    const refused = `${bump.summary}. ${bump.detail}`;
    io.log('warn', refused);
    await approve(io, { question: 'Publish anyway?', refused, flag: '--bump-required-version' });
  }
  if (args.dry_run === true) {
    return { result: plan };
  }
  const options: PublishOptions = {
    message,
    validate,
    adopt_tables: adopts,
    bump_required_version: bump !== null,
  };
  return {
    commit: async ({ output, signal, writes }) => {
      const progress = output.progress('Publishing');
      try {
        const published = await writes.publish(options, signal);
        progress.stop(published.outcome === 'published' ? 'Published' : 'Nothing was published');
        return published;
      } catch (error) {
        progress.stop('Publishing stopped');
        throw error;
      }
    },
  };
};

/** Plans the publication with a dry run of `options`. */
async function planned(
  options: PublishOptions,
  io: CommandIO,
  reads: PublicationReads,
  signal: AbortSignal,
): Promise<PublishResponse> {
  const planning = io.progress('Planning the publication');
  try {
    const plan = await reads.plan({ ...options, dry_run: true }, signal);
    planning.stop('Planned the publication');
    return plan;
  } catch (error) {
    planning.stop('Planning stopped');
    throw error;
  }
}

/**
 * Asks `question` and fails the command when the user declines. A run without
 * a terminal fails and names `flag`.
 */
async function approve(
  io: CommandIO,
  approval: { question: string; refused: string; flag: string },
): Promise<void> {
  const { question, refused, flag } = approval;
  const confirmed = await io.confirm({
    message: question,
    initialValue: false,
    nonInteractive: { abort: `${refused} Pass ${flag} to approve. Nothing was published.` },
  });
  if (!confirmed) {
    throw new CommandFailedError(`${refused} Nothing was published.`);
  }
}
