import { describe, expect, it, vi } from 'vitest';
import {
  CommandCancelledError,
  CommandInputError,
} from '@noemata/commands/command_input_errors.ts';
import { CommandRunTranscript, runInTranscript } from './command_run_transcript.ts';
import { pendingPromptId, serializeCommandRun } from './serialize_command_run.ts';

const FIRST_ATTEMPT = { remembered: new Map(), through: null };

/** Waits for the next pending prompt and returns its ID. */
function nextPrompt(transcript: CommandRunTranscript): Promise<number> {
  return vi.waitFor(() => pendingPromptId(transcript));
}

describe('CommandRunTranscript', () => {
  it('records output and settles prompts with their display answers', async () => {
    const transcript = new CommandRunTranscript(new AbortController().signal, FIRST_ATTEMPT);
    const run = runInTranscript(transcript, async (io) => {
      io.intro('Publish');
      const progress = io.progress('Planning', { total: 2 });
      progress.update(2, { message: 'Planned' });
      progress.stop('Planned 2 changes');
      io.note('M a.json', 'Changes');
      const target = await io.select({
        message: 'Target',
        options: [{ value: 'staging', label: 'Staging' }],
        nonInteractive: { abort: '--target' },
      });
      const token = await io.secret({ message: 'Token', nonInteractive: { abort: '--token' } });
      const channels = await io.multiselect({
        message: 'Channels',
        options: [
          { value: 'slack', label: 'Slack' },
          { value: 'email', label: 'Email' },
        ],
        nonInteractive: { answer: [] },
      });
      io.log('step', `${target} ${token.length} ${channels.join(',')}`);
      io.outro('Done');
    });
    transcript.answer(await nextPrompt(transcript), { select: 'staging' });
    transcript.answer(await nextPrompt(transcript), { secret: 'abc' });
    transcript.answer(await nextPrompt(transcript), { multiselect: ['email', 'slack'] });
    await run;

    expect(serializeCommandRun(transcript.getSnapshot())).toEqual([
      'intro Publish',
      'progress Planned 2/2 stopped: Planned 2 changes',
      'note Changes: M a.json',
      'prompt select = Staging',
      'prompt secret = ••••••••',
      'prompt multiselect = Email, Slack',
      'step staging 3 email,slack',
      'outro Done',
      'status succeeded',
    ]);
  });

  it('keeps a prompt pending when the run refuses its answer', async () => {
    const transcript = new CommandRunTranscript(new AbortController().signal, FIRST_ATTEMPT);
    const run = runInTranscript(transcript, async (io) => {
      await io.number({ message: 'Limit', maximum: 10, nonInteractive: { answer: 1 } });
    });
    const id = pendingPromptId(transcript);

    expect(() => transcript.answer(id, { number: 20 })).toThrow(
      new CommandInputError('Enter a number of at most 10.'),
    );
    expect(() => transcript.answer(id, { text: '5' })).toThrow(
      new CommandInputError('Expected a number answer.'),
    );
    transcript.answer(id, { number: 5 });
    await run;

    expect(serializeCommandRun(transcript.getSnapshot())).toEqual([
      'prompt number = 5',
      'status succeeded',
    ]);
  });

  it('ends the run as cancelled when the user cancels a prompt', async () => {
    const transcript = new CommandRunTranscript(new AbortController().signal, FIRST_ATTEMPT);
    let thrown: unknown;
    const run = runInTranscript(transcript, async (io) => {
      try {
        await io.confirm({ message: 'Adopt?', nonInteractive: { answer: false } });
      } catch (error) {
        thrown = error;
        throw error;
      }
    });
    transcript.cancel();
    await run;

    expect(thrown).toBeInstanceOf(CommandCancelledError);
    expect(serializeCommandRun(transcript.getSnapshot())).toEqual([
      'prompt confirm cancelled',
      'status cancelled',
    ]);
  });

  it('cancels the pending prompt when the signal aborts', async () => {
    const controller = new AbortController();
    const transcript = new CommandRunTranscript(controller.signal, FIRST_ATTEMPT);
    const run = runInTranscript(transcript, async (io) => {
      await io.text({ message: 'Name', nonInteractive: { abort: '--name' } });
    });
    controller.abort();
    await run;

    expect(serializeCommandRun(transcript.getSnapshot())).toEqual([
      'prompt text cancelled',
      'status cancelled',
    ]);
  });

  it('records a thrown error as a failed run', async () => {
    const transcript = new CommandRunTranscript(new AbortController().signal, FIRST_ATTEMPT);
    await runInTranscript(transcript, async (io) => {
      io.log('warn', 'Slow');
      throw new Error('Not enough privileges.');
    });

    expect(transcript.getSnapshot().status).toEqual({
      failed: { message: 'Not enough privileges.' },
    });
  });

  it('refuses a second prompt while one is pending', async () => {
    const transcript = new CommandRunTranscript(new AbortController().signal, FIRST_ATTEMPT);
    const first = transcript.io.confirm({ message: 'One?', nonInteractive: { answer: true } });

    await expect(
      transcript.io.confirm({ message: 'Two?', nonInteractive: { answer: true } }),
    ).rejects.toThrow(new CommandInputError('Another prompt is already active.'));
    transcript.answer(pendingPromptId(transcript), { confirm: true });
    await expect(first).resolves.toBe(true);
  });
});
