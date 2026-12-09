import type { Subscription } from 'rxjs';
import {
  defer,
  finalize,
  firstValueFrom,
  from,
  NEVER,
  Observable,
  Subject,
  Subscriber,
  throwError,
} from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { abortableShareReplay } from './abortable_share_replay.ts';

describe('abortableShareReplay', () => {
  test('multicasts a single source subscription to multiple consumers', () => {
    let subscribeCount = 0;
    const subject = new Subject<number>();
    const source$ = defer(() => {
      subscribeCount++;
      return subject;
    }).pipe(abortableShareReplay());

    const a: number[] = [];
    const b: number[] = [];
    const subA = source$.subscribe((v) => a.push(v));
    const subB = source$.subscribe((v) => b.push(v));

    subject.next(1);
    subject.next(2);

    expect(subscribeCount).toBe(1);
    expect(a).toEqual([1, 2]);
    expect(b).toEqual([1, 2]);

    subA.unsubscribe();
    subB.unsubscribe();
  });

  test('replays the latest value to late subscribers while in-flight', () => {
    const subject = new Subject<number>();
    const source$ = subject.pipe(abortableShareReplay());

    const a: number[] = [];
    const subA = source$.subscribe((v) => a.push(v));
    subject.next(42);

    const b: number[] = [];
    const subB = source$.subscribe((v) => b.push(v));

    expect(b).toEqual([42]);

    subA.unsubscribe();
    subB.unsubscribe();
  });

  test('tears down source when refCount drops to zero before completion', () => {
    const teardown = vi.fn();
    const source$ = new Observable<number>(() => teardown).pipe(abortableShareReplay());

    const subA = source$.subscribe();
    const subB = source$.subscribe();

    expect(teardown).not.toHaveBeenCalled();

    subA.unsubscribe();
    expect(teardown).not.toHaveBeenCalled();

    subB.unsubscribe();
    expect(teardown).toHaveBeenCalledTimes(1);
  });

  test('re-subscribes to source after abort when a new consumer arrives', () => {
    let subscribeCount = 0;
    const source$ = defer(() => {
      subscribeCount++;
      return NEVER;
    }).pipe(abortableShareReplay());

    const subA = source$.subscribe();
    subA.unsubscribe();

    const subB = source$.subscribe();
    expect(subscribeCount).toBe(2);

    subB.unsubscribe();
  });

  test('latches final value forever after source completes', () => {
    let subscribeCount = 0;
    const subject = new Subject<number>();
    const source$ = defer(() => {
      subscribeCount++;
      return subject;
    }).pipe(abortableShareReplay());

    const subA = source$.subscribe();
    subject.next(7);
    subject.complete();
    subA.unsubscribe();

    const received: number[] = [];
    let completed = false;
    const subB = source$.subscribe({
      next: (v) => received.push(v),
      complete: () => {
        completed = true;
      },
    });

    expect(subscribeCount).toBe(1);
    expect(received).toEqual([7]);
    expect(completed).toBe(true);

    subB.unsubscribe();
  });

  test('does not tear down or re-subscribe on refCount transitions after completion', () => {
    let subscribeCount = 0;
    const teardown = vi.fn();
    const source$ = defer(() => {
      subscribeCount++;
      return new Observable<number>((subscriber) => {
        subscriber.next(1);
        subscriber.complete();
        return teardown;
      });
    }).pipe(abortableShareReplay());

    source$.subscribe().unsubscribe();
    source$.subscribe().unsubscribe();
    source$.subscribe().unsubscribe();

    expect(subscribeCount).toBe(1);
  });

  test('resets on error so the next subscribe retries the source', () => {
    let subscribeCount = 0;
    const source$ = defer(() => {
      subscribeCount++;
      return throwError(() => new Error('boom'));
    }).pipe(abortableShareReplay());

    const errors: Error[] = [];
    source$.subscribe({ error: (e) => errors.push(e as Error) });
    source$.subscribe({ error: (e) => errors.push(e as Error) });

    expect(subscribeCount).toBe(2);
    expect(errors.map((e) => e.message)).toEqual(['boom', 'boom']);
  });

  test('propagates abort via finalize when last consumer leaves', () => {
    const finalized = vi.fn();
    const source$ = NEVER.pipe(finalize(finalized), abortableShareReplay());

    const subs = [source$.subscribe(), source$.subscribe()];
    expect(finalized).not.toHaveBeenCalled();

    subs.forEach((s) => s.unsubscribe());
    expect(finalized).toHaveBeenCalledTimes(1);
  });

  test('latches an async-completing source read take-one (firstValueFrom)', async () => {
    let subscribeCount = 0;
    // `from(Promise)` emits its value and `complete`s back to back in a
    // microtask; `firstValueFrom` unsubscribes the instant it gets the value,
    // mid-emission. The latch must still engage so repeated reads don't re-run.
    const source$ = defer(() => {
      subscribeCount++;
      return from(Promise.resolve(7));
    }).pipe(abortableShareReplay());

    expect(await firstValueFrom(source$)).toBe(7);
    expect(await firstValueFrom(source$)).toBe(7);
    expect(await firstValueFrom(source$)).toBe(7);

    expect(subscribeCount).toBe(1);
  });

  test('still tears down a non-completing source after a take-one read', async () => {
    const teardown = vi.fn();
    // Emits a value but never completes, so the deferred teardown (the consumer
    // unsubscribed mid-emission) must still fire once the microtask runs.
    const source$ = new Observable<number>((subscriber) => {
      subscriber.next(1);
      return teardown;
    }).pipe(abortableShareReplay());

    expect(await firstValueFrom(source$)).toBe(1);
    await Promise.resolve();

    expect(teardown).toHaveBeenCalledTimes(1);
  });

  test('a re-entrant subscriber mid-emission replays instead of re-running the source', () => {
    // The diamond a context extend makes: a consumer receives the first value
    // and, inside that synchronous delivery, a sibling subscribes the same
    // shared source. `sourceSub` is not assigned until the outer
    // `source.subscribe()` returns, so without a latch the operator starts a
    // SECOND source subscription — and its emission is pushed to the existing
    // subscribers, which is a duplicate value, not a replay.
    let subscribeCount = 0;
    const source$ = defer(() => {
      subscribeCount++;
      return new Observable<number>((subscriber) => {
        subscriber.next(1);
      });
    }).pipe(abortableShareReplay());

    const outer: number[] = [];
    const inner: number[] = [];
    const sub = source$.subscribe((value) => {
      outer.push(value);
      if (inner.length === 0) {
        source$.subscribe((nested) => inner.push(nested)).unsubscribe();
      }
    });

    expect(subscribeCount).toBe(1);
    expect(inner).toEqual([1]);
    expect(outer).toEqual([1]);

    sub.unsubscribe();
  });

  test('a subscriber arriving during teardown gets a fresh source subscription', () => {
    let subscribeCount = 0;
    const source$ = defer(() => {
      subscribeCount++;
      return NEVER;
    }).pipe(abortableShareReplay());

    const subs: Subscription[] = [];
    subs.push(source$.subscribe());
    subs.forEach((s) => s.unsubscribe());
    subs.length = 0;

    subs.push(source$.subscribe());
    expect(subscribeCount).toBe(2);
    subs.forEach((s) => s.unsubscribe());
  });

  test("a subscriber leaving during another subscriber's replay keeps the source", () => {
    let subscribeCount = 0;
    const subject = new Subject<number>();
    const source$ = defer(() => {
      subscribeCount++;
      return subject;
    }).pipe(abortableShareReplay());

    const first = source$.subscribe();
    subject.next(1);
    const received: number[] = [];
    const second = source$.subscribe((value) => {
      received.push(value);
      first.unsubscribe();
    });
    subject.next(2);

    expect(received).toEqual([1, 2]);
    expect(subscribeCount).toBe(1);
    second.unsubscribe();
  });

  test('a source that fails while subscribing is subscribed again by the next reader', () => {
    let attempts = 0;
    const source$ = defer(() =>
      ++attempts === 1 ? throwError(() => new Error('boom')) : from([7]),
    ).pipe(abortableShareReplay());

    const errors: unknown[] = [];
    source$.subscribe({ error: (error) => errors.push(error) });
    const values: number[] = [];
    source$.subscribe((value) => values.push(value));

    expect(errors).toHaveLength(1);
    expect(values).toEqual([7]);
    expect(attempts).toBe(2);
  });

  test('a teardown while the source subscribes unsubscribes the source', () => {
    const teardown = vi.fn();
    const consumer = new Subscriber<number>();
    const source$ = new Observable<number>(() => {
      consumer.unsubscribe();
      return teardown;
    }).pipe(abortableShareReplay());

    source$.subscribe(consumer);

    expect(teardown).toHaveBeenCalledTimes(1);
  });

  test('a subscriber that reconnects from an error handler keeps its connection', () => {
    let attempts = 0;
    let live = 0;
    const source$ = new Observable<number>((subscriber) => {
      if (++attempts === 1) {
        subscriber.error(new Error('first'));
        return;
      }
      live++;
      subscriber.next(42);
      return () => live--;
    }).pipe(abortableShareReplay());

    let retry: Subscription | undefined;
    source$.subscribe({ error: () => (retry = source$.subscribe(() => {})) });
    const later: number[] = [];
    const reader = source$.subscribe((value) => later.push(value));
    retry!.unsubscribe();
    reader.unsubscribe();

    expect({ attempts, live, later }).toEqual({ attempts: 2, live: 0, later: [42] });
  });

  test('delivers the error to every subscriber and resubscribes after it', () => {
    let attempts = 0;
    const cause = new Error('source failed');
    const source$ = defer(() => {
      attempts++;
      return throwError(() => cause);
    }).pipe(abortableShareReplay());

    const errors: unknown[] = [];
    source$.subscribe({ error: (error: unknown) => errors.push(error) });
    source$.subscribe({ error: (error: unknown) => errors.push(error) });

    expect({ attempts, errors }).toEqual({
      attempts: 2,
      errors: [cause, cause],
    });
  });
});
