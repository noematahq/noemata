import { afterEach, beforeEach, expect, it } from 'vitest';
import { CommandAbortedError } from '@noemata/commands/command_errors.ts';
import type { CommandEventDTO } from '@noemata/specs/api/commands/command_specs.ts';
import { createEventCommandIO } from './event_command_io.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

it('streams output and progress and uses configured non-interactive prompt answers', async () => {
  const events: CommandEventDTO[] = [];
  const io = createEventCommandIO((event) => events.push(event), lifetime.signal);
  io.intro('Read parts');
  io.log('warn', 'Careful.');
  io.note('a.json\nb.json', 'Parts');
  const first = io.progress('Listing');
  const second = io.progress('Reading', { total: 4 });
  second.update(1);
  second.update(3, { total: 5, message: 'Reading parts' });
  second.stop('Read');
  first.stop('Listed');
  io.outro('Done.');
  expect({
    events,
    confirmed: await io.confirm({ message: 'Go?', nonInteractive: { answer: true } }),
    refused: await io
      .text({ message: 'Name', nonInteractive: { abort: 'Pass --name.' } })
      .catch((error: unknown) => CommandAbortedError.is(error)),
  }).toEqual({
    events: [
      { intro: { title: 'Read parts' } },
      { log: { level: 'warn', message: 'Careful.' } },
      { note: { title: 'Parts', message: 'a.json\nb.json' } },
      { progress: { id: 1, message: 'Listing', total: null } },
      { progress: { id: 2, message: 'Reading', total: 4 } },
      { progress_update: { id: 2, current: 1, total: 4, message: 'Reading' } },
      { progress_update: { id: 2, current: 3, total: 5, message: 'Reading parts' } },
      { progress_done: { id: 2, message: 'Read' } },
      { progress_done: { id: 1, message: 'Listed' } },
      { outro: { message: 'Done.' } },
    ],
    confirmed: true,
    refused: true,
  });
});
