import { Subject, of, throwError } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { oneEmission } from './one_emission.ts';
import { SecondEmissionError } from './one_emission_errors.ts';

describe('oneEmission', () => {
  test('passes the first value through and propagates completion', () => {
    const events: unknown[] = [];
    of(1)
      .pipe(oneEmission('the source'))
      .subscribe({
        next: (value) => events.push(value),
        complete: () => events.push('complete'),
      });
    expect(events).toEqual([1, 'complete']);
  });

  test('errors on a second emission instead of dropping it', () => {
    const source = new Subject<number>();
    const events: unknown[] = [];
    source.pipe(oneEmission('the source')).subscribe({
      next: (value) => events.push(value),
      error: (error) => events.push(error),
    });
    source.next(1);
    source.next(2);
    expect(events).toEqual([1, expect.any(SecondEmissionError)]);
    expect((events[1] as Error).message).toContain('the source');
  });

  test('does not complete on the value by itself', () => {
    const source = new Subject<number>();
    const events: unknown[] = [];
    source.pipe(oneEmission('the source')).subscribe({
      next: (value) => events.push(value),
      complete: () => events.push('complete'),
    });
    source.next(1);
    expect(events).toEqual([1]);
  });

  test('propagates a source error', () => {
    const failure = new Error('boom');
    const events: unknown[] = [];
    throwError(() => failure)
      .pipe(oneEmission('the source'))
      .subscribe({ error: (error) => events.push(error) });
    expect(events).toEqual([failure]);
  });
});
