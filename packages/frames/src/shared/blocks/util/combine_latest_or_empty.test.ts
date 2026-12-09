import { describe, expect, test } from 'vitest';
import { of, Subject } from 'rxjs';
import { combineLatestOrEmpty } from './combine_latest_or_empty.ts';

describe('combineLatestOrEmpty', () => {
  test('emits [] for an empty fan-out, where combineLatest([]) emits nothing', () => {
    const seen: number[][] = [];
    let completed = false;
    combineLatestOrEmpty<number>([]).subscribe({
      next: (value) => seen.push(value),
      complete: () => {
        completed = true;
      },
    });
    expect(seen).toEqual([[]]);
    expect(completed).toBe(true);
  });

  test('combines a non-empty fan-out like combineLatest', () => {
    const seen: number[][] = [];
    const late$ = new Subject<number>();
    combineLatestOrEmpty([of(1), late$]).subscribe((value) => seen.push(value));

    expect(seen).toEqual([]);
    late$.next(2);
    late$.next(3);
    expect(seen).toEqual([
      [1, 2],
      [1, 3],
    ]);
  });
});
