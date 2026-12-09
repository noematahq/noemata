import { describe, expect, test } from 'vitest';
import { EntryRevalidation } from './entry_revalidation.ts';
import { recordingDependent } from './testing/recording_dependent.ts';

describe('EntryRevalidation', () => {
  test('an execution reaches every attached dependent and ends when the query ends', async () => {
    const entry = new EntryRevalidation();
    const reader = recordingDependent();
    entry.attach(reader);

    const end = entry.begin();
    expect(reader.executions).toHaveLength(1);

    let finished = false;
    void reader.executions[0]!.then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);

    end();
    await Promise.resolve();
    expect(finished).toBe(true);
  });

  test('a dependent attached during an execution is told about it at once', () => {
    const entry = new EntryRevalidation();
    const end = entry.begin();

    const late = recordingDependent();
    entry.attach(late);
    expect(late.executions).toHaveLength(1);

    end();
  });

  test('an entry forwards executions of the entries it reads, once per execution', () => {
    // `derived` reads `source` directly and through `middle`: a diamond.
    const source = new EntryRevalidation();
    const middle = new EntryRevalidation();
    const derived = new EntryRevalidation();
    source.attach(middle);
    source.attach(derived);
    middle.attach(derived);

    const reader = recordingDependent();
    derived.attach(reader);

    const end = source.begin();
    expect(reader.executions).toHaveLength(1);
    end();
  });

  test('a detached or disposed dependent is not told about later executions', () => {
    const entry = new EntryRevalidation();
    const detached = recordingDependent();
    const disposed = recordingDependent();
    entry.attach(detached);
    entry.attach(disposed);

    entry.detach(detached);
    entry.begin()();
    expect(detached.executions).toHaveLength(0);
    expect(disposed.executions).toHaveLength(1);

    entry.dispose();
    entry.begin()();
    expect(disposed.executions).toHaveLength(1);
  });
});
