import { Box, Button } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { sleep } from '@noemata/std/abort.ts';
import type { CommandOperations, PhasedCommand } from '@noemata/commands/command_phases.ts';
import { CommandRun } from './command_run.ts';
import { CommandRunFlyout } from './command_run_flyout.tsx';
import type { CommandPromptAnswer } from './command_run_transcript.ts';

const meta = preview.meta({
  title: 'Commands/RunFlyout',
  component: CommandRunFlyout,
  parameters: { layout: 'fullscreen' },
});

const STEP_MS = 400;

/** Read operations available while a command asks questions. */
interface StoryReads {
  /** Takes as long as a read, such as one step of planning a publication. */
  read(signal: AbortSignal): Promise<void>;
}

/** Write operations available only to a command's commit. */
interface StoryWrites {
  /** Takes as long as a write, such as publishing a revision. */
  write(signal: AbortSignal): Promise<void>;
}

type StoryCommand = PhasedCommand<null, StoryReads, StoryWrites, void>;

const OPERATIONS: CommandOperations<StoryReads, StoryWrites> = {
  reads: { read: (signal) => sleep(STEP_MS, signal) },
  writes: { write: (signal) => sleep(STEP_MS * 3, signal) },
};

/** Stable empty answers so rendering does not restart the run. */
const NO_ANSWERS: readonly CommandPromptAnswer[] = [];

/** Publish after approving table adoption and a required-version bump. */
const publish: StoryCommand = async ({ io, signal, reads }) => {
  io.intro('Publish to client_model_check');
  const planning = io.progress('Planning publication', { total: 4 });
  for (let step = 1; step <= 4; step++) {
    await reads.read(signal);
    planning.update(step);
  }
  planning.stop('Planned 3 changes');
  io.note(
    [
      'M  @frames/services/index.page.json',
      'A  @frames/k8s/events.view.json',
      'D  @frames/legacy/hosts.frame.json',
    ].join('\n'),
    'Changes',
  );
  io.log('step', 'Validated 42 frames');
  const adopt = await io.confirm({
    message: 'Adopt the tables k8s_events and otel_logs_v2? No deployment owns them.',
    initialValue: false,
    nonInteractive: { abort: 'Pass --adopt-tables k8s_events,otel_logs_v2 to adopt them.' },
  });
  if (!adopt) {
    throw new Error('Publication refused: k8s_events and otel_logs_v2 need an owner.');
  }
  const bump = await io.confirm({
    message: 'This publication raises the required version to 0.42. Publish anyway?',
    nonInteractive: { abort: 'Pass --bump-required-version to publish.' },
  });
  if (!bump) {
    io.outro('Nothing published');
    return { result: undefined };
  }
  return {
    commit: async ({ output, signal: applying, writes }) => {
      const publishing = output.progress('Publishing');
      await writes.write(applying);
      publishing.stop('Wrote revision gen3');
      output.outro('Published client_model_check at gen3');
    },
  };
};

/** Every prompt kind, in the order `CommandIO` declares them. */
const everyPrompt: StoryCommand = async ({ io }) => {
  io.intro('Every prompt');
  await io.select({
    message: 'Which environment?',
    options: [
      { value: 'staging', label: 'staging', hint: 'staging.noemata.sh' },
      { value: 'production', label: 'production', hint: 'demo.noemata.sh' },
    ],
    nonInteractive: { abort: 'Pass --environment.' },
  });
  await io.confirm({
    message: 'Continue with the remaining prompts?',
    nonInteractive: { answer: true },
  });
  await io.text({
    message: 'Workflow name',
    placeholder: 'error-rate-alert',
    required: true,
    validate: (value) =>
      /^[a-z][a-z0-9-]*$/.test(value) ? null : 'Use lowercase letters, digits, and dashes.',
    nonInteractive: { abort: 'Pass --name.' },
  });
  await io.secret({
    message: 'Slack webhook URL',
    required: true,
    nonInteractive: { abort: 'Pass the value on stdin.' },
  });
  await io.number({
    message: 'Maximum alerts per hour',
    initialValue: 10,
    minimum: 1,
    maximum: 100,
    integer: true,
    nonInteractive: { answer: 10 },
  });
  await io.date({
    message: 'Start date',
    placeholder: '2026-12-06',
    nonInteractive: { abort: 'Pass --from.' },
  });
  await io.duration({
    message: 'Evaluation window',
    initialValue: '5m',
    nonInteractive: { answer: '5m' },
  });
  await io.multiselect({
    message: 'Notify which channels?',
    options: [
      { value: 'slack', label: 'Slack' },
      { value: 'email', label: 'Email', hint: 'The on-call rotation' },
      { value: 'pagerduty', label: 'PagerDuty' },
    ],
    required: true,
    nonInteractive: { abort: 'Pass --channels.' },
  });
  return {
    commit: async ({ output, signal, writes }) => {
      await writes.write(signal);
      output.outro('Saved');
    },
  };
};

/**
 * `secret set`, where the declaration changes the flow: only a secret that
 * already has a value asks whether to replace it.
 */
const secretSet: StoryCommand = async ({ io }) => {
  io.intro('Set a secret');
  const path = await io.select({
    message: 'Which secret?',
    options: [
      { value: 'slack/webhook', label: 'slack/webhook', hint: 'Managed, has a value' },
      { value: 'github/token', label: 'github/token', hint: 'Managed, no value' },
      { value: 'smtp/password', label: 'smtp/password', hint: 'Environment' },
    ],
    nonInteractive: { abort: 'Pass the declaration path.' },
  });
  await io.secret({ message: 'Value', required: true, nonInteractive: { abort: 'Pass --value.' } });
  if (path === 'slack/webhook') {
    const replace = await io.confirm({
      message: 'slack/webhook already has a value. Replace it with a new revision?',
      initialValue: false,
      nonInteractive: { abort: 'Pass --replace.' },
    });
    if (!replace) {
      io.outro('Kept the current value');
      return { result: undefined };
    }
  }
  return {
    commit: async ({ output, signal, writes }) => {
      const writing = output.progress('Storing the value');
      await writes.write(signal);
      writing.stop('Stored a new revision');
      output.outro(`${path} updated`);
    },
  };
};

/**
 * `workflow create`, where the template changes the questions that follow.
 * Switching the template and back fills in the first template's answers again.
 */
const workflowCreate: StoryCommand = async ({ io }) => {
  io.intro('Create a workflow');
  const template = await io.select({
    message: 'Template',
    options: [
      {
        value: 'error_rate',
        label: 'Error rate alert',
        hint: 'Alerts when 5xx responses exceed a share of requests',
      },
      { value: 'latency', label: 'Latency alert', hint: 'Alerts on p95 latency' },
    ],
    nonInteractive: { abort: 'Pass --template.' },
  });
  const threshold =
    template === 'error_rate'
      ? `${await io.number({
          message: 'Error rate threshold (%)',
          initialValue: 5,
          minimum: 0,
          maximum: 100,
          nonInteractive: { answer: 5 },
        })}%`
      : await io.duration({
          message: 'p95 latency threshold',
          initialValue: '500ms',
          nonInteractive: { answer: '500ms' },
        });
  const name = await io.text({
    message: 'Name',
    initialValue: template === 'error_rate' ? 'checkout-error-rate' : 'checkout-latency',
    required: true,
    nonInteractive: { abort: 'Pass --name.' },
  });
  const schedule = await io.duration({
    message: 'Run every',
    initialValue: '1m',
    nonInteractive: { answer: '1m' },
  });
  const enable = await io.confirm({
    message: `Enable ${name} after creating it?`,
    nonInteractive: { answer: false },
  });
  return {
    commit: async ({ output, signal, writes }) => {
      const writing = output.progress(`Writing @frames/workflows/${name}.workflow.json`);
      await writes.write(signal);
      writing.stop(`Created ${name}: alert above ${threshold}, every ${schedule}`);
      output.outro(enable ? `${name} is enabled` : `${name} is disabled`);
    },
  };
};

/** A run that warns, then fails while applying. */
const failing: StoryCommand = async ({ io }) => {
  io.intro('Reinstall resources');
  io.log('warn', 'otel_metrics_sum_old is not declared by any pack.');
  return {
    commit: async ({ output, signal }) => {
      const install = output.progress('Installing resources', { total: 12 });
      for (let step = 1; step <= 5; step++) {
        await sleep(STEP_MS / 2, signal);
        install.update(step);
      }
      throw new Error('Code: 497. DB::Exception: default: Not enough privileges to CREATE TABLE.');
    },
  };
};

/** A started run and the controller that aborts it. */
interface StoryRun {
  run: CommandRun<null, StoryReads, StoryWrites, void>;
  controller: AbortController;
}

/**
 * Starts `command` and answers prompts in order as they appear, so a story
 * can show a finished transcript.
 */
function startRun(command: StoryCommand, answers: readonly CommandPromptAnswer[]): StoryRun {
  const controller = new AbortController();
  const run = new CommandRun(command, null, OPERATIONS, controller.signal);
  const remaining = [...answers];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = run.subscribe(() => {
    const pending = run
      .getSnapshot()
      .entries.find(
        (entry) => 'prompt' in entry.content && 'pending' in entry.content.prompt.state,
      );
    const answer = remaining[0];
    if (pending === undefined || answer === undefined || timer !== undefined) {
      return;
    }
    // Answer outside the listener, after the pending prompt has rendered.
    timer = setTimeout(() => {
      timer = undefined;
      remaining.shift();
      run.answer(pending.id, answer);
    }, 0);
  });
  controller.signal.addEventListener('abort', () => {
    unsubscribe();
    clearTimeout(timer);
  });
  return { run, controller };
}

/** Shows a run in the flyout. Closing it, starting another run, or unmounting aborts the run. */
function RunStory({
  command,
  words,
  answers = NO_ANSWERS,
}: {
  command: StoryCommand;
  words: string;
  answers?: readonly CommandPromptAnswer[];
}) {
  const [run, setRun] = useState<StoryRun | null>(() => startRun(command, answers));
  useEffect(() => () => run?.controller.abort(), [run]);

  return (
    <Box height="100vh" bg="bg" padding="xl">
      <Button size="sm" variant="secondary" onClick={() => setRun(startRun(command, answers))}>
        Run {words}
      </Button>
      {run === null ? null : (
        <CommandRunFlyout command={words} run={run.run} onClose={() => setRun(null)} />
      )}
    </Box>
  );
}

const PUBLISH_ANSWERS: CommandPromptAnswer[] = [{ confirm: true }, { confirm: true }];
const PUBLISH_DECLINED: CommandPromptAnswer[] = [{ confirm: false }];
const EVERY_PROMPT_ANSWERS: CommandPromptAnswer[] = [
  { select: 'staging' },
  { confirm: true },
  { text: 'error-rate-alert' },
  { secret: 'https://hooks.slack.com/services/T000/B000/XXXX' },
  { number: 20 },
  { date: '2026-12-06' },
  { duration: '15m' },
  { multiselect: ['slack', 'pagerduty'] },
];

/** Publish, waiting for an answer to each decision. */
export const Publish = meta.story({
  render: () => <RunStory command={publish} words="publish" />,
});

/** Publish with both decisions approved. */
export const PublishApproved = meta.story({
  render: () => <RunStory command={publish} words="publish" answers={PUBLISH_ANSWERS} />,
});

/** Publish where declining table adoption fails the run. */
export const PublishDeclined = meta.story({
  render: () => <RunStory command={publish} words="publish" answers={PUBLISH_DECLINED} />,
});

/** Every prompt kind, waiting for answers. */
export const EveryPrompt = meta.story({
  render: () => <RunStory command={everyPrompt} words="prompts" />,
});

/** Every prompt kind, answered: the transcript keeps each question and answer. */
export const EveryPromptAnswered = meta.story({
  render: () => <RunStory command={everyPrompt} words="prompts" answers={EVERY_PROMPT_ANSWERS} />,
});

/** Only a secret that already has a value asks whether to replace it. */
export const SecretSet = meta.story({
  render: () => <RunStory command={secretSet} words="secret set" />,
});

/** The template decides the threshold question; switching back restores the earlier answers. */
export const WorkflowCreate = meta.story({
  render: () => <RunStory command={workflowCreate} words="workflow create" />,
});

/** A warning, then a database error while applying. */
export const Failed = meta.story({
  render: () => <RunStory command={failing} words="resource reinstall" />,
});
