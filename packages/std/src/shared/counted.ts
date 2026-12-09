/** `count` followed by `noun`, or by `plural` (default `${noun}s`) when `count` is not 1. */
export function counted(count: number, noun: string, plural = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : plural}`;
}
