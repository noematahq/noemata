import { describe, expect, it, vi } from 'vitest';
import { CommandInputError } from '@noemata/commands/command_input_errors.ts';
import type { PhasedCommand } from '@noemata/commands/command_phases.ts';
import { CommandRun } from './command_run.ts';
import { pendingPromptId, serializeCommandRun } from './serialize_command_run.ts';

/** Records applied changes so tests can assert which writes occurred. */
interface TestWrites {
  apply(change: string): void;
}

type TestCommand = PhasedCommand<null, null, TestWrites, string>;
type TestRun = CommandRun<null, null, TestWrites, string>;

/** Starts `command` with writes recorded in `written`. */
function start(command: TestCommand, signal = new AbortController().signal) {
  const written: string[] = [];
  const writes: TestWrites = { apply: (change) => written.push(change) };
  return { run: new CommandRun(command, null, { reads: null, writes }, signal), written };
}

/** Waits for the run to ask its next prompt and returns that prompt's ID. */
function nextPrompt(run: TestRun): Promise<number> {
  return vi.waitFor(() => pendingPromptId(run));
}

/** Waits until the run serializes to `lines`. */
function settled(run: TestRun, lines: string[]): Promise<void> {
  return vi.waitFor(() => expect(serializeCommandRun(run.getSnapshot())).toEqual(lines));
}

/** The ID of the first prompt entry whose question is `message`. */
function promptId(run: TestRun, message: string): number {
  const entry = run.getSnapshot().entries.find((item) => {
    if (!('prompt' in item.content)) {
      return false;
    }
    return Object.values(item.content.prompt.request).some((prompt) => prompt.message === message);
  });
  if (entry === undefined) {
    throw new Error(`No prompt asks "${message}".`);
  }
  return entry.id;
}

/** Asks for an environment, a name, a confirmation that names both, and notes. */
const deploy: TestCommand = async ({ io }) => {
  const environment = await io.select({
    message: 'Environment',
    options: [
      { value: 'staging', label: 'Staging' },
      { value: 'production', label: 'Production' },
    ],
    nonInteractive: { abort: '--environment' },
  });
  const name = await io.text({ message: 'Name', nonInteractive: { abort: '--name' } });
  const confirmed = await io.confirm({
    message: `Deploy ${name} to ${environment}?`,
    nonInteractive: { answer: false },
  });
  await io.text({ message: 'Notes', nonInteractive: { answer: '' } });
  if (!confirmed) {
    return { result: 'declined' };
  }
  return {
    commit: async ({ writes }) => {
      writes.apply(`${name}@${environment}`);
      return 'deployed';
    },
  };
};

/** The template decides whether the threshold is a number or a duration. */
const create: TestCommand = async ({ io }) => {
  const template = await io.select({
    message: 'Template',
    options: [
      { value: 'rate', label: 'Rate' },
      { value: 'latency', label: 'Latency' },
    ],
    nonInteractive: { abort: '--template' },
  });
  if (template === 'rate') {
    await io.number({ message: 'Rate threshold', nonInteractive: { answer: 5 } });
  } else {
    await io.duration({ message: 'Latency threshold', nonInteractive: { answer: '1s' } });
  }
  await io.text({ message: 'Name', nonInteractive: { abort: '--name' } });
  await io.confirm({ message: 'Create?', nonInteractive: { answer: false } });
  return { result: 'declined' };
};

describe('CommandRun', () => {
  it('restarts with earlier answers and the changed answer', async () => {
    const { run, written } = start(deploy);
    run.answer(await nextPrompt(run), { select: 'staging' });
    run.answer(await nextPrompt(run), { text: 'api' });
    await nextPrompt(run);
    run.change(promptId(run, 'Name'), { text: 'web' });

    await settled(run, [
      'prompt select = Staging',
      'prompt text = web',
      'prompt confirm pending',
      'status asking',
    ]);
    expect(written).toEqual([]);
  });

  it('fills in later answers, except for a question whose wording changed', async () => {
    const { run } = start(deploy);
    run.answer(await nextPrompt(run), { select: 'staging' });
    run.answer(await nextPrompt(run), { text: 'api' });
    run.answer(await nextPrompt(run), { confirm: true });
    await nextPrompt(run);
    run.change(promptId(run, 'Environment'), { select: 'production' });
    await settled(run, [
      'prompt select = Production',
      'prompt text pending draft "api"',
      'status asking',
    ]);

    run.answer(pendingPromptId(run), { text: 'api' });
    // "Deploy api to production?" is a new question, so it has no draft.
    await settled(run, [
      'prompt select = Production',
      'prompt text = api',
      'prompt confirm pending',
      'status asking',
    ]);
  });

  it('starts new-branch questions empty and restores answers when switching back', async () => {
    const { run } = start(create);
    run.answer(await nextPrompt(run), { select: 'rate' });
    run.answer(await nextPrompt(run), { number: 7 });
    run.answer(await nextPrompt(run), { text: 'checkout' });
    await nextPrompt(run);

    run.change(promptId(run, 'Template'), { select: 'latency' });
    await settled(run, ['prompt select = Latency', 'prompt duration pending', 'status asking']);
    run.answer(pendingPromptId(run), { duration: '2s' });
    await settled(run, [
      'prompt select = Latency',
      'prompt duration = 2s',
      'prompt text pending draft "checkout"',
      'status asking',
    ]);

    run.change(promptId(run, 'Template'), { select: 'rate' });
    await settled(run, ['prompt select = Rate', 'prompt number pending draft 7', 'status asking']);
  });

  it('tells repeated questions apart by how often the command asked them', async () => {
    const command: TestCommand = async ({ io }) => {
      await io.text({ message: 'Tag', nonInteractive: { answer: '' } });
      await io.text({ message: 'Tag', nonInteractive: { answer: '' } });
      await io.confirm({ message: 'Done?', nonInteractive: { answer: false } });
      return { result: 'done' };
    };
    const { run } = start(command);
    run.answer(await nextPrompt(run), { text: 'a' });
    run.answer(await nextPrompt(run), { text: 'b' });
    await nextPrompt(run);
    run.change(promptId(run, 'Tag'), { text: 'c' });

    await settled(run, ['prompt text = c', 'prompt text pending draft "b"', 'status asking']);
  });

  it('writes only in the commit and locks the answers once it starts', async () => {
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const command: TestCommand = async ({ io }) => {
      const name = await io.text({ message: 'Name', nonInteractive: { abort: '--name' } });
      return {
        commit: async ({ writes }) => {
          await blocked;
          writes.apply(name);
          return name;
        },
      };
    };
    const { run, written } = start(command);
    const id = await nextPrompt(run);
    run.answer(id, { text: 'api' });
    await settled(run, ['prompt text = api', 'status committing']);

    expect(written).toEqual([]);
    expect(run.canChange(id)).toBe(false);
    expect(() => run.change(id, { text: 'web' })).toThrow(
      new CommandInputError('This answer can no longer change.'),
    );
    release();
    expect(await run.settled()).toEqual({ value: 'api' });
    expect(written).toEqual(['api']);
  });

  it('fails a commit that asks a question', async () => {
    const command: TestCommand = async ({ io }) => ({
      commit: async () => {
        await io.confirm({ message: 'Sure?', nonInteractive: { answer: true } });
        return 'asked';
      },
    });
    const { run } = start(command);

    expect(await run.settled()).toEqual({
      error: new CommandInputError('A command cannot ask a question after it starts committing.'),
    });
    await vi.waitFor(() =>
      expect(run.getSnapshot().status).toEqual({
        failed: { message: 'A command cannot ask a question after it starts committing.' },
      }),
    );
  });

  it('cancels the current attempt when its signal aborts', async () => {
    const controller = new AbortController();
    const { run, written } = start(deploy, controller.signal);
    await nextPrompt(run);
    controller.abort();

    expect(await run.settled()).toBeNull();
    await settled(run, ['prompt select cancelled', 'status cancelled']);
    expect(written).toEqual([]);
  });
});
