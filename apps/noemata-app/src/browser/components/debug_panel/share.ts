/**
 * Formats `part` as a whole percentage of `whole`, or `–` when `whole` is
 * zero. A partial share that rounds to 100% reads `>99%`, and a nonzero share
 * that rounds to 0% reads `<1%`.
 */
export function share(part: number, whole: number): string {
  if (whole === 0) {
    return '–';
  }
  const percent = Math.round((part / whole) * 100);
  if (percent === 100 && part < whole) {
    return '>99%';
  }
  if (percent === 0 && part > 0) {
    return '<1%';
  }
  return `${percent}%`;
}
