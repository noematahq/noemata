import { describe, expect, test } from 'vitest';
import { of } from 'rxjs';
import { Context } from './context.ts';
import { ContextReadLedger } from './context_read_ledger.ts';
import { EntryRevalidation } from './entry_revalidation.ts';
import { recordingDependent } from './testing/recording_dependent.ts';

describe('ContextReadLedger', () => {
  test('entry sub-ledgers record locally and propagate to the parent', () => {
    const ledger = new ContextReadLedger();
    ledger.record('direct');
    ledger.entry('a').record('fromA');
    ledger.entry('b').record('fromB');

    expect([...ledger.keys()].sort()).toEqual(['direct', 'fromA', 'fromB']);
    expect([...ledger.entry('a').keys()]).toEqual(['fromA']);
    expect([...ledger.entry('b').keys()]).toEqual(['fromB']);
  });

  test('entry returns the same sub-ledger per name; getEntry never creates', () => {
    const ledger = new ContextReadLedger();
    expect(ledger.getEntry('a')).toBeUndefined();
    const entry = ledger.entry('a');
    expect(ledger.entry('a')).toBe(entry);
    expect(ledger.getEntry('a')).toBe(entry);
    expect(ledger.getEntry('b')).toBeUndefined();
  });

  test('one key read through two scopes attaches the dependent to both entries', () => {
    // Two `@expr/context` scopes each declare `rows`; a node reads the key
    // through each scope in turn.
    const first = new Context();
    const second = new Context();
    first.declare(['rows']);
    second.declare(['rows']);
    first.publish('rows', of(1));
    second.publish('rows', of(2));

    const dependent = recordingDependent();
    const ledger = new ContextReadLedger({ dependent });
    ledger.recording(first).get('rows');
    ledger.recording(second).get('rows');

    second.revalidationOf('rows').begin()();
    expect(dependent.executions).toHaveLength(1);
    first.revalidationOf('rows').begin()();
    expect(dependent.executions).toHaveLength(2);
  });

  test('an entry sub-ledger is replaced when its entry gets new revalidation state', () => {
    const ledger = new ContextReadLedger();
    const first = new EntryRevalidation();
    const sub = ledger.entry('alias', first);
    expect(ledger.entry('alias', first)).toBe(sub);

    // The key left `extend` and came back: fresh state, fresh sub-ledger.
    const second = new EntryRevalidation();
    const renewed = ledger.entry('alias', second);
    expect(renewed).not.toBe(sub);
    expect(ledger.getEntry('alias')).toBe(renewed);

    const context = new Context();
    context.declare(['rows']);
    renewed.recording(context).get('rows');
    const reader = recordingDependent();
    second.attach(reader);
    context.revalidationOf('rows').begin()();
    expect(reader.executions).toHaveLength(1);
  });
});
