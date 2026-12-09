import { describe, expect, test } from 'vitest';
import {
  BehaviorSubject,
  defer,
  Observable,
  Subject,
  firstValueFrom,
  of,
  switchAll,
  finalize,
} from 'rxjs';
import {
  Context,
  ContextKeyAlreadyDeclaredError,
  ContextSetComputedError,
  ContextKeyNotFoundError,
} from './context.ts';
import { createContextKey } from './context_key.ts';
import { guardCircularResolution } from './circular_resolution.ts';

/** Helper: flatten `Observable<Observable<T>>` → first value. */
async function getValue<T>(ctx: Context, key: string): Promise<T> {
  return firstValueFrom(ctx.get<T>(key).pipe(switchAll()));
}

describe('Context', () => {
  test('set and get a binding with default', async () => {
    const ctx = new Context();
    ctx.set('count', new BehaviorSubject(42));

    const value = await getValue<number>(ctx, 'count');
    expect(value).toBe(42);
  });

  test('setBindingValue() updates a binding', async () => {
    const ctx = new Context();
    ctx.set('name', new BehaviorSubject('a'));
    ctx.setBindingValue('name', 'b');

    const value = await getValue<string>(ctx, 'name');
    expect(value).toBe('b');
  });

  test('subscribers receive current value synchronously on subscribe', () => {
    const ctx = new Context();
    ctx.set('count', new BehaviorSubject(0));
    ctx.setBindingValue('count', 42);

    // BehaviorSubject delivers the current value on the same tick.
    // Flatten the outer proxy to reach the inner value.
    const received: number[] = [];
    const sub = ctx
      .get<number>('count')
      .pipe(switchAll())
      .subscribe((v) => received.push(v));
    sub.unsubscribe();

    expect(received).toEqual([42]);
  });

  test('set() registers a read-only computed value', async () => {
    const ctx = new Context();
    ctx.set('data', of('hello'));

    const value = await getValue<string>(ctx, 'data');
    expect(value).toBe('hello');
  });

  test('setBindingValue() on a computed value throws ContextSetComputedError', () => {
    const ctx = new Context();
    ctx.set('data', of('hello'));

    expect(() => ctx.setBindingValue('data', 'nope')).toThrow(ContextSetComputedError);
  });

  test('get() on undeclared key throws ContextKeyNotFoundError', () => {
    const ctx = new Context();

    expect(() => ctx.get('missing')).toThrow(ContextKeyNotFoundError);
  });

  test('duplicate set throws ContextKeyAlreadyDeclaredError', () => {
    const ctx = new Context();
    ctx.set('count', new BehaviorSubject(0));

    expect(() => ctx.set('count', new BehaviorSubject(1))).toThrow(ContextKeyAlreadyDeclaredError);
  });

  test('duplicate set for computed throws ContextKeyAlreadyDeclaredError', () => {
    const ctx = new Context();
    ctx.set('data', of(1));

    expect(() => ctx.set('data', of(2))).toThrow(ContextKeyAlreadyDeclaredError);
  });

  test('child context inherits parent bindings', async () => {
    const parent = new Context();
    parent.set('theme', new BehaviorSubject('dark'));

    const child = parent.createChild();
    const value = await getValue<string>(child, 'theme');
    expect(value).toBe('dark');
  });

  test('child context can shadow parent keys', async () => {
    const parent = new Context();
    parent.set('count', new BehaviorSubject(1));

    const child = parent.createChild();
    child.set('count', new BehaviorSubject(99));

    const parentValue = await getValue<number>(parent, 'count');
    const childValue = await getValue<number>(child, 'count');

    expect(parentValue).toBe(1);
    expect(childValue).toBe(99);
  });

  test('setBindingValue() on child walks up to parent binding', async () => {
    const parent = new Context();
    parent.set('count', new BehaviorSubject(0));

    const child = parent.createChild();
    child.setBindingValue('count', 42);

    const parentValue = await getValue<number>(parent, 'count');
    expect(parentValue).toBe(42);
  });

  test('has() checks local and parent', () => {
    const parent = new Context();
    parent.set('a', new BehaviorSubject(''));

    const child = parent.createChild();
    child.set('b', of(1));

    expect(child.has('a')).toBe(true);
    expect(child.has('b')).toBe(true);
    expect(child.has('c')).toBe(false);
  });

  test('debug() returns context state', () => {
    const ctx = new Context();
    ctx.set('count', new BehaviorSubject(5));
    ctx.set('data', of('hello'));

    const info = ctx.debug();
    expect(Object.fromEntries(info.entries)).toEqual({
      count: { kind: 'binding', hasValue: true, lastValue: 5 },
      data: { kind: 'computed', hasValue: true, lastValue: undefined },
    });
    expect(info.parent).toBeNull();
  });

  test('debug() includes parent chain', () => {
    const parent = new Context();
    parent.set('a', new BehaviorSubject(''));

    const child = parent.createChild();
    child.set('b', new BehaviorSubject(0));

    const info = child.debug();
    expect(Object.fromEntries(info.entries)).toEqual({
      b: { kind: 'binding', hasValue: true, lastValue: 0 },
    });
    expect(Object.fromEntries(info.parent!.entries)).toEqual({
      a: { kind: 'binding', hasValue: true, lastValue: '' },
    });
  });

  test('dispose() cleans up bindings and unlinks from parent', () => {
    const parent = new Context();
    const child = parent.createChild();
    child.set('x', new BehaviorSubject(0));

    let completed = false;
    child
      .get('x')
      .pipe(switchAll())
      .subscribe({
        complete: () => {
          completed = true;
        },
      });

    child.dispose();
    expect(completed).toBe(true);

    // Child should be unlinked from parent
    expect(parent.createChild()).toBeDefined();
  });

  test('typed ContextKey works with set/get', async () => {
    const CountKey = createContextKey<number>('Count');
    const ctx = new Context();
    ctx.set(CountKey, new BehaviorSubject(10));

    const value = await firstValueFrom(ctx.get(CountKey).pipe(switchAll()));
    expect(value).toBe(10);
  });

  test('typed ContextKey is identity-based', async () => {
    const Key1 = createContextKey<number>('count');
    const Key2 = createContextKey<number>('count');
    const ctx = new Context();
    ctx.set(Key1, new BehaviorSubject(1));
    ctx.set(Key2, new BehaviorSubject(2));

    expect(await firstValueFrom(ctx.get(Key1).pipe(switchAll()))).toBe(1);
    expect(await firstValueFrom(ctx.get(Key2).pipe(switchAll()))).toBe(2);
  });

  test('createChild() returns a child context', async () => {
    const parent = new Context();
    parent.set('a', new BehaviorSubject('hello'));

    const child = parent.createChild();
    const value = await getValue<string>(child, 'a');
    expect(value).toBe('hello');
  });

  test('update() adds values', async () => {
    const ctx = new Context();
    const child = ctx.createChild();

    child.update({
      count: new BehaviorSubject(10),
      data: of('hello'),
    });

    expect(await getValue<number>(child, 'count')).toBe(10);
    expect(await getValue<string>(child, 'data')).toBe('hello');
  });

  test('update() keeps a re-published BehaviorSubject and the value written into it', async () => {
    const ctx = new Context();
    const child = ctx.createChild();

    const count$ = new BehaviorSubject(1);
    child.update({ count: count$ });
    expect(await getValue<number>(child, 'count')).toBe(1);

    // User sets count to 42.
    child.setBindingValue('count', 42);
    expect(await getValue<number>(child, 'count')).toBe(42);

    // A cycle that recompiles to the same subject must not reset it — which is
    // the usual case, since a compiler holds its subject across cycles.
    child.update({ count: count$ });
    expect(await getValue<number>(child, 'count')).toBe(42);
  });

  test('update() rebinds a key to a different BehaviorSubject', async () => {
    // A different subject means the compiler deliberately rebuilt the binding
    // (a changed `@expr/local_state` key). Keeping the old one leaves the
    // compiler writing where nobody reads.
    const ctx = new Context();
    const child = ctx.createChild();

    child.update({ count: new BehaviorSubject(1) });
    child.setBindingValue('count', 42);
    expect(await getValue<number>(child, 'count')).toBe(42);

    const replacement$ = new BehaviorSubject(99);
    child.update({ count: replacement$ });
    expect(await getValue<number>(child, 'count')).toBe(99);

    // The slot is the new subject, so writes reach the readers.
    child.setBindingValue('count', 7);
    expect(replacement$.getValue()).toBe(7);
    expect(await getValue<number>(child, 'count')).toBe(7);
  });

  test('update() replaces computed values', async () => {
    const ctx = new Context();
    const child = ctx.createChild();

    child.update({ data: of('first') });
    expect(await getValue<string>(child, 'data')).toBe('first');

    child.update({ data: of('second') });
    expect(await getValue<string>(child, 'data')).toBe('second');
  });

  test('update() removes keys absent from subsequent call', () => {
    const ctx = new Context();
    const child = ctx.createChild();

    child.update({
      keep: new BehaviorSubject('yes'),
      remove: new BehaviorSubject(0),
    });

    expect(child.has('keep')).toBe(true);
    expect(child.has('remove')).toBe(true);

    child.update({ keep: new BehaviorSubject('yes') });

    expect(child.has('keep')).toBe(true);
    expect(child.has('remove')).toBe(false);
  });

  test('update() can switch a key from binding to computed', async () => {
    const ctx = new Context();
    const child = ctx.createChild();

    child.update({ val: new BehaviorSubject(1) });
    expect(await getValue<number>(child, 'val')).toBe(1);

    child.update({ val: of(42) });
    expect(await getValue<number>(child, 'val')).toBe(42);
  });

  // --- Observable replacement propagation tests ---

  test('update() propagates computed replacement to existing subscribers', async () => {
    const ctx = new Context();
    const child = ctx.createChild();

    child.update({ data: of('first') });

    // Subscribe before replacement
    const received: string[] = [];
    child
      .get<string>('data')
      .pipe(switchAll())
      .subscribe((v) => received.push(v));

    expect(received).toEqual(['first']);

    // Replace source — subscriber should receive new value
    child.update({ data: of('second') });

    expect(received).toEqual(['first', 'second']);
  });

  test('publish() fills a declared slot without waiting for update()', async () => {
    const ctx = new Context();
    ctx.declare(['pending']);

    const received: string[] = [];
    ctx.get<string>('pending').pipe(switchAll()).subscribe(received.push.bind(received));
    expect(received).toEqual([]);

    ctx.publish('pending', of('landed'));

    expect(received).toEqual(['landed']);
  });

  test('publish() leaves an unchanged source alone, so consumers do not resubscribe', () => {
    const ctx = new Context();
    let subscribes = 0;
    const source = new Observable<string>((subscriber) => {
      subscribes++;
      subscriber.next('value');
    });

    ctx.publish('data', source);
    ctx.get<string>('data').pipe(switchAll()).subscribe();
    expect(subscribes).toBe(1);

    ctx.publish('data', source);
    expect(subscribes).toBe(1);
  });

  test('update() removes a key that only publish() installed', async () => {
    // A cycle that suspends publishes entries but never reaches its update();
    // without the sweep the key would shadow the ancestor's binding for good.
    const parent = new Context();
    parent.set('shadowed', of('outer'));
    const child = parent.createChild();

    child.publish('shadowed', of('inner'));
    child.update({ other: of('x') });

    // The child's own slot is gone, so the ancestor's binding shows through.
    expect(await getValue<string>(child, 'shadowed')).toBe('outer');
  });

  test('update() unsubscribes old computed source on replacement', () => {
    const ctx = new Context();
    const child = ctx.createChild();

    let oldFinalized = false;
    const oldSource = new Subject<string>();
    const tracked = oldSource.pipe(
      finalize(() => {
        oldFinalized = true;
      }),
    );

    child.update({ data: tracked });

    // Subscribe to the context key (activates refCount on shareReplay)
    const sub = child.get<string>('data').pipe(switchAll()).subscribe();

    expect(oldFinalized).toBe(false);

    // Replace source — switchAll() unsubscribes from old
    child.update({ data: of('new') });

    expect(oldFinalized).toBe(true);

    sub.unsubscribe();
  });

  test('update() completing a removed key completes proxy subscribers', () => {
    const ctx = new Context();
    const child = ctx.createChild();

    child.update({ temp: of('value') });

    let completed = false;
    child.get<string>('temp').subscribe({
      complete: () => {
        completed = true;
      },
    });

    // Remove the key
    child.update({});

    expect(completed).toBe(true);
  });

  test('get() returns Observable<Observable<T>> for computed values', () => {
    const ctx = new Context();
    ctx.set('data', of('hello'));

    // The outer Observable should emit an inner Observable
    const received: unknown[] = [];
    ctx.get('data').subscribe((inner) => received.push(inner));

    expect(received).toHaveLength(1);
    // Inner should be an Observable (the original of('hello'))
    expect(typeof (received[0] as { subscribe: unknown }).subscribe).toBe('function');
  });

  test('value$() shares one source subscription among readers and follows replacement', () => {
    const ctx = new Context();
    let connections = 0;
    const source = new Subject<number>();
    ctx.set(
      'x',
      new Observable<number>((subscriber) => {
        connections++;
        return source.subscribe(subscriber);
      }),
    );

    expect(ctx.value$('x')).toBe(ctx.value$('x'));
    const child = ctx.createChild();
    expect(child.value$('x')).toBe(ctx.value$('x'));

    const a: number[] = [];
    const b: number[] = [];
    const subA = ctx.value$<number>('x').subscribe((value) => a.push(value));
    const subB = child.value$<number>('x').subscribe((value) => b.push(value));
    source.next(1);
    ctx.publish('x', of(2));

    expect(connections).toBe(1);
    expect(a).toEqual([1, 2]);
    expect(b).toEqual([1, 2]);
    subA.unsubscribe();
    subB.unsubscribe();
  });

  test('value$() is dropped with its slot', () => {
    const ctx = new Context();
    ctx.update({ x: of(1) });
    const before = ctx.value$('x');
    ctx.update({});
    expect(() => ctx.value$('x')).toThrow(ContextKeyNotFoundError);
    ctx.update({ x: of(2) });
    expect(ctx.value$('x')).not.toBe(before);
  });

  test('value$() errors when an entry reads its own slot before its first value', () => {
    const ctx = new Context();
    ctx.declare(['a']);
    const cycle = new Error('cycle');
    const errors: unknown[] = [];
    // Connected before the entry is published, so the read comes through the
    // stream's existing connection.
    ctx.value$('a').subscribe({ error: (error) => errors.push(error) });
    ctx.publish(
      'a',
      guardCircularResolution(
        ctx,
        'a',
        defer(() => ctx.value$('a')),
        () => cycle,
      ),
    );
    expect(errors).toEqual([cycle]);
  });
});
