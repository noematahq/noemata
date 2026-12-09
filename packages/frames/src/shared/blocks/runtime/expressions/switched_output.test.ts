import {
  BehaviorSubject,
  combineLatest,
  EMPTY,
  map,
  Observable,
  of,
  Subject,
  switchMap,
  take,
  throwError,
} from 'rxjs';
import { describe, expect, test } from 'vitest';
import { constantSource, type MaybePromise } from './expression_source.ts';
import { CompletedWithoutValueError } from './expression_source_errors.ts';
import { SwitchedOutput } from './switched_output.ts';

/** A source that counts its subscriptions and active subscribers. */
function countedSource<T>(inner: Observable<T>) {
  const counts = { subscribed: 0, active: 0 };
  const source$ = new Observable<T>((subscriber) => {
    counts.subscribed++;
    counts.active++;
    const subscription = inner.subscribe(subscriber);
    return () => {
      counts.active--;
      subscription.unsubscribe();
    };
  });
  return { source$, counts };
}

function record<T>(source$: Observable<T>) {
  const events: unknown[] = [];
  const subscription = source$.subscribe({
    next: (value) => events.push(value),
    error: (error: unknown) => events.push({ error }),
    complete: () => events.push('complete'),
  });
  return { events, subscription };
}

describe('SwitchedOutput', () => {
  test('subscribes the current source only while it has subscribers', () => {
    const { source$, counts } = countedSource(new BehaviorSubject(1));
    const output = new SwitchedOutput<number>(null);
    output.next(source$);
    expect(counts).toEqual({ subscribed: 0, active: 0 });

    const first = record(output);
    const second = record(output);
    expect(counts).toEqual({ subscribed: 1, active: 1 });
    expect([first.events, second.events]).toEqual([[1], [1]]);

    first.subscription.unsubscribe();
    second.subscription.unsubscribe();
    expect(counts).toEqual({ subscribed: 1, active: 0 });
  });

  test('replays the latest value of the current source to late subscribers', () => {
    const source$ = new Subject<number>();
    const output = new SwitchedOutput<number>(null);
    output.next(source$);
    const early = record(output);
    source$.next(1);
    source$.next(2);

    const late = record(output);
    expect({ early: early.events, late: late.events }).toEqual({ early: [1, 2], late: [2] });
  });

  test('switching unsubscribes the old source, clears the replay, and subscribes the new one', () => {
    const a = countedSource(new BehaviorSubject('a'));
    const b = countedSource(new Subject<string>());
    const output = new SwitchedOutput<string>(null);
    output.next(a.source$);
    const { events } = record(output);

    output.next(b.source$);
    expect({ a: a.counts, b: b.counts }).toEqual({
      a: { subscribed: 1, active: 0 },
      b: { subscribed: 1, active: 1 },
    });
    expect(record(output).events).toEqual([]);
    expect(events).toEqual(['a']);
  });

  test('next with the current source is a no-op', () => {
    const { source$, counts } = countedSource(new BehaviorSubject(1));
    const output = new SwitchedOutput<number>(null);
    output.next(source$);
    const { events } = record(output);
    output.next(source$);
    expect({ counts, events }).toEqual({ counts: { subscribed: 1, active: 1 }, events: [1] });
  });

  test('a completing source keeps its value and does not complete the output', () => {
    const { source$, counts } = countedSource(of(7));
    const output = new SwitchedOutput<number>(null);
    output.next(source$);
    const first = record(output);
    first.subscription.unsubscribe();
    const second = record(output);

    expect({ first: first.events, second: second.events, counts }).toEqual({
      first: [7],
      second: [7],
      counts: { subscribed: 1, active: 0 },
    });
  });

  test('a source error reaches subscribers and a later subscriber runs the source again', () => {
    let runs = 0;
    const failing$ = new Observable<number>((subscriber) => {
      runs++;
      subscriber.next(runs);
      subscriber.error(new Error(`run ${runs}`));
    });
    const output = new SwitchedOutput<number>(null);
    output.next(failing$);

    const first = record(output);
    const second = record(output);
    expect({ first: first.events, second: second.events, runs }).toEqual({
      first: [1, { error: new Error('run 1') }],
      second: [2, { error: new Error('run 2') }],
      runs: 2,
    });
  });

  test('complete ends the output for current and later subscribers', () => {
    const { source$, counts } = countedSource(new BehaviorSubject(1));
    const output = new SwitchedOutput<number>(null);
    output.next(source$);
    const current = record(output);
    output.complete();
    output.next(of(2));

    expect({ current: current.events, later: record(output).events, counts }).toEqual({
      current: [1, 'complete'],
      later: ['complete'],
      counts: { subscribed: 1, active: 0 },
    });
  });

  test('a subscriber that switches the source during an emission drops the old source', () => {
    const a = new BehaviorSubject('a');
    const b = new BehaviorSubject('b');
    const output = new SwitchedOutput<string>(null);
    output.next(a);
    const events: string[] = [];
    output.subscribe((value) => {
      events.push(value);
      if (value === 'a') {
        output.next(b);
      }
    });
    a.next('a2');

    expect({ events, observedA: a.observed }).toEqual({ events: ['a', 'b'], observedA: false });
  });

  test('a take-one consumer leaves a completing source latched', () => {
    const { source$, counts } = countedSource(of(1));
    const output = new SwitchedOutput<number>(null);
    output.next(source$);
    const first = record(output.pipe(take(1)));
    const second = record(output.pipe(take(1)));
    expect({ first: first.events, second: second.events, counts }).toEqual({
      first: [1, 'complete'],
      second: [1, 'complete'],
      counts: { subscribed: 1, active: 0 },
    });
  });
});

/** The outcome of `evaluate()`: a value, `'empty'` for {@link CompletedWithoutValueError}, or another error. */
async function outcome<T>(evaluate: () => MaybePromise<T>): Promise<unknown> {
  try {
    return { value: await evaluate() };
  } catch (error) {
    return CompletedWithoutValueError.is(error) ? 'empty' : { error };
  }
}

describe('SwitchedOutput.evaluate', () => {
  test('throws at once when the current source completes without a value', () => {
    const output = new SwitchedOutput<number>(null);
    output.next(EMPTY);
    expect(() => output.evaluate()).toThrow(CompletedWithoutValueError);
  });

  test('throws when the current source completed without a value before the evaluation', () => {
    const output = new SwitchedOutput<number>(null);
    output.next(EMPTY);
    const subscriber = record(output);
    expect(() => output.evaluate()).toThrow(CompletedWithoutValueError);
    expect(subscriber.events).toEqual([]);
  });

  test('rejects when the current source completes later, and the output does not complete', async () => {
    const source$ = new Subject<number>();
    const output = new SwitchedOutput<number>(null);
    output.next(source$);
    const subscriber = record(output);
    const evaluation = outcome(() => output.evaluate());
    source$.complete();
    expect({ evaluation: await evaluation, events: subscriber.events }).toEqual({
      evaluation: 'empty',
      events: [],
    });
  });

  test('a waiting evaluation fails when a later plain source completes without a value', async () => {
    const output = new SwitchedOutput<number>(null);
    const evaluation = outcome(() => output.evaluate());
    output.next(EMPTY);
    expect(await evaluation).toBe('empty');
  });

  test('a waiting evaluation unsubscribes and evaluates a later ExpressionSource', async () => {
    const output = new SwitchedOutput<number>(null);
    const evaluation = outcome(() => output.evaluate());
    output.next(constantSource(2));
    const { source$, counts } = countedSource(of(3));
    output.next(source$);
    expect({ evaluation: await evaluation, counts }).toEqual({
      evaluation: { value: 2 },
      counts: { subscribed: 0, active: 0 },
    });
  });

  test('a waiting evaluation fails when a later ExpressionSource completed without a value', async () => {
    const empty = new SwitchedOutput<number>(null);
    empty.next(EMPTY);
    const output = new SwitchedOutput<number>(null);
    const evaluation = outcome(() => output.evaluate());
    output.next(empty);
    expect(await evaluation).toBe('empty');
  });
});

describe('SwitchedOutput.update', () => {
  /** An output that follows the joined values of two part outputs it owns. */
  function joined() {
    const output = new SwitchedOutput<string>(null);
    const a = new SwitchedOutput<string>(output);
    const b = new SwitchedOutput<string>(output);
    a.next(of('a1'));
    b.next(of('b1'));
    output.next(combineLatest([a, b]).pipe(map((values) => values.join('-'))));
    return { a, b, output };
  }

  test('delivers one value computed from every part the update changed', () => {
    const { a, b, output } = joined();
    const { events } = record(output);
    output.update(() => {
      a.next(of('a2'));
      b.next(of('b2'));
    });

    expect(events).toEqual(['a1-b1', 'a2-b2']);
  });

  test('keeps the previous value while a switched part is pending, then delivers once', () => {
    const { a, b, output } = joined();
    const { events } = record(output);
    const later$ = new Subject<string>();
    output.update(() => {
      a.next(later$);
      b.next(of('b2'));
    });
    const pending = { events: [...events], late: [...record(output).events] };
    later$.next('a2');

    expect({ pending, events }).toEqual({
      pending: { events: ['a1-b1'], late: ['a1-b1'] },
      events: ['a1-b1', 'a2-b2'],
    });
  });

  test('a later update keeps waiting for a part that is still pending', () => {
    const { a, b, output } = joined();
    const { events } = record(output);
    const later$ = new Subject<string>();
    output.update(() => {
      a.next(later$);
    });
    output.update(() => {
      b.next(of('b2'));
    });
    const before = [...events];
    later$.next('a2');

    expect({ before, events }).toEqual({ before: ['a1-b1'], events: ['a1-b1', 'a2-b2'] });
  });

  test('waits for a part whose own update is pending', () => {
    const { a, b, output } = joined();
    // Owned by `output` through `a`.
    const inner = new SwitchedOutput<string>(a);
    inner.next(of('i1'));
    a.next(inner);
    const { events } = record(output);
    const later$ = new Subject<string>();
    output.update(() => {
      // An in-place update of the part: it keeps its source and switches one of its own.
      inner.update(() => {
        inner.next(later$);
      });
      b.next(of('b2'));
    });
    const before = [...events];
    later$.next('i2');

    expect({ before, events }).toEqual({ before: ['i1-b1'], events: ['i1-b1', 'i2-b2'] });
  });

  test('does not wait for a part without subscribers', () => {
    const { a, b, output } = joined();
    const unused = new SwitchedOutput<string>(output);
    const { events } = record(output);
    output.update(() => {
      unused.next(new Subject<string>());
      a.next(of('a2'));
      b.next(of('b2'));
    });

    expect(events).toEqual(['a1-b1', 'a2-b2']);
  });

  test('does not wait for an output it does not own that a subscriber switches during the change', () => {
    const { a, b, output } = joined();
    const { events } = record(output);
    const unrelated = new SwitchedOutput<string>(null);
    unrelated.next(of('u1'));
    record(unrelated);
    a.subscribe((value) => {
      if (value === 'a2') {
        unrelated.next(new Subject<string>());
      }
    });
    output.update(() => {
      a.next(of('a2'));
      b.next(of('b2'));
    });

    expect(events).toEqual(['a1-b1', 'a2-b2']);
  });

  test('does not wait for an update of an output it does not own that runs during the change', () => {
    const { a, b, output } = joined();
    const { events } = record(output);
    const unrelated = new SwitchedOutput<string>(null);
    const part = new SwitchedOutput<string>(unrelated);
    unrelated.next(part);
    record(unrelated);
    output.update(() => {
      unrelated.update(() => {
        part.next(new Subject<string>());
      });
      a.next(of('a2'));
      b.next(of('b2'));
    });

    expect(events).toEqual(['a1-b1', 'a2-b2']);
  });

  test('keeps waiting while the value of a part reaches the source through asynchronous work', () => {
    const output = new SwitchedOutput<string>(null);
    const a = new SwitchedOutput<string>(output);
    const b = new SwitchedOutput<string>(output);
    a.next(of('a1'));
    b.next(of('b1'));
    const responses: Record<string, Subject<string>> = {
      a1: new BehaviorSubject('r1'),
      a2: new Subject<string>(),
    };
    const response$ = a.pipe(switchMap((value) => responses[value]));
    output.next(combineLatest([response$, b]).pipe(map((values) => values.join('-'))));
    const { events } = record(output);
    const later$ = new Subject<string>();
    output.update(() => {
      a.next(later$);
      b.next(of('b2'));
    });
    later$.next('a2');
    const requested = [...events];
    responses.a2.next('r2');

    expect({ requested, events }).toEqual({
      requested: ['r1-b1'],
      events: ['r1-b1', 'r2-b2'],
    });
  });

  test('delivers the kept value when a pending part loses its last subscriber', () => {
    const { a, b, output } = joined();
    const { events } = record(output);
    const side = new SwitchedOutput<string>(output);
    const { subscription } = record(side);
    output.update(() => {
      side.next(new Subject<string>());
      a.next(of('a2'));
      b.next(of('b2'));
    });
    const before = [...events];
    subscription.unsubscribe();

    expect({ before, events }).toEqual({ before: ['a1-b1'], events: ['a1-b1', 'a2-b2'] });
  });

  test('does not wait for a part whose source completed without a value', () => {
    const { a, b, output } = joined();
    const { events } = record(output);
    const side = new SwitchedOutput<string>(output);
    record(side);
    output.update(() => {
      side.next(EMPTY);
      a.next(of('a2'));
      b.next(of('b2'));
    });

    expect(events).toEqual(['a1-b1', 'a2-b2']);
  });

  test('delivers nothing for an update that changes no part', () => {
    const { output } = joined();
    const { events } = record(output);
    output.update(() => {});

    expect(events).toEqual(['a1-b1']);
  });

  test('drops a source error that a later switch in the update replaces', () => {
    const output = new SwitchedOutput<string>(null);
    output.next(of('a'));
    const { events } = record(output);
    output.update(() => {
      output.next(throwError(() => new Error('replaced')));
      output.next(of('b'));
    });
    output.update(() => {
      output.next(throwError(() => new Error('kept')));
    });

    expect(events).toEqual(['a', 'b', { error: new Error('kept') }]);
  });
});
