import type { Column as ArrowColumn } from '@uwdata/flechette';

/** Gathers Arrow column values by index; out-of-range indices produce `null`. */
export function gatherValues(src: ArrowColumn<unknown>, indices: ArrayLike<number>): unknown[] {
  const n = indices.length;
  const length = src.length;
  let reads = 0;
  for (let i = 0; i < n; i += 1) {
    const index = indices[i];
    if (index >= 0 && index < length) {
      reads += 1;
    }
  }
  const values: unknown[] = new Array(n);
  if (reads >= length) {
    const source = src.toArray();
    for (let i = 0; i < n; i += 1) {
      const index = indices[i];
      values[i] = index < 0 || index >= length ? null : source[index];
    }
    return values;
  }
  for (let i = 0; i < n; i += 1) {
    const index = indices[i];
    values[i] = index < 0 || index >= length ? null : src.at(index);
  }
  return values;
}
