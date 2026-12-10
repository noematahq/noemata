import { describe, expect, test } from 'vitest';
import { firstValueFrom, toArray } from 'rxjs';
import type { CommandSpec } from '@noemata/commands/command.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { CommandRegistry } from '@noemata/commands/command_registry.ts';
import { ts } from '@noemata/tinyschema';
import type { CommandRunEvent, CommandRunner } from './command_runner.ts';
import { createRegistryCommandRunner } from './registry_command_runner.ts';

interface Host {
  name: string;
}

const GREET_SPEC: CommandSpec<'greet', { ok?: boolean }, { greeted: string }, { step: number }> = {
  name: 'greet',
  title: 'Greet',
  description: 'Greets the host.',
  help: () => 'greet',
  options: ts.object({ ok: ts.boolean() }, { additionalProperties: false }),
  json: ts.robject({ greeted: ts.string() }),
  events: ts.robject({ step: ts.number() }),
};

function registry(onSignal?: (signal: AbortSignal) => void) {
  return new CommandRegistry<{}, Host>().registerCommand(GREET_SPEC, async () => ({
    json: async (context) => {
      onSignal?.(context.signal);
      context.io.intro('Greet');
      context.io.log('info', `hello ${context.host.name}`);
      context.io.note(context.host.name, 'Host');
      const progress = context.io.progress('working', { total: 2 });
      progress.update(1);
      progress.update(2, { message: 'finishing' });
      progress.stop('worked');
      context.emit({ step: 1 });
      context.io.outro('Greeted.');
      if (context.args.ok === false) {
        throw new CommandFailedError('Nobody to greet.', { option: 'ok' });
      }
      return { greeted: context.host.name };
    },
  }));
}

async function events(runner: CommandRunner, args: Record<string, unknown>) {
  return firstValueFrom(runner.run('greet', args, 'json').pipe(toArray()));
}

describe('createRegistryCommandRunner', () => {
  test('emits output, events, and the outcome of a run', async () => {
    const runner = createRegistryCommandRunner(registry(), () => ({ name: 'dev' }));
    expect(await events(runner, {})).toEqual<CommandRunEvent[]>([
      { log: 'Greet' },
      { log: 'hello dev' },
      { log: 'Host\ndev' },
      { progress: { id: 1, message: 'working', total: 2 } },
      { progress_update: { id: 1, current: 1, total: 2, message: 'working' } },
      { progress_update: { id: 1, current: 2, total: 2, message: 'finishing' } },
      { progress_done: { id: 1, message: 'worked' } },
      { log: '{"step":1}' },
      { log: 'Greeted.' },
      { outcome: { greeted: 'dev' } },
    ]);
  });

  test('ends a run that throws a command failure with its message and option', async () => {
    const runner = createRegistryCommandRunner(registry(), () => ({ name: 'dev' }));
    expect((await events(runner, { ok: false })).at(-1)).toEqual({
      failed: { message: 'Nobody to greet.', option: 'ok' },
    });
  });

  test('errors when the request does not match the command', async () => {
    const runner = createRegistryCommandRunner(registry(), () => ({ name: 'dev' }));
    await expect(events(runner, { ok: 'yes' })).rejects.toThrow(/do not match its options/);
  });

  test('aborts the run signal when the subscription ends', async () => {
    let seen: AbortSignal | null = null;
    const runner = createRegistryCommandRunner(
      registry((signal) => {
        seen = signal;
      }),
      () => ({ name: 'dev' }),
    );
    const subscription = runner.run('greet', {}, 'json').subscribe();
    await new Promise((resolve) => setTimeout(resolve, 0));
    subscription.unsubscribe();
    expect(seen!.aborted).toBe(true);
  });
});
