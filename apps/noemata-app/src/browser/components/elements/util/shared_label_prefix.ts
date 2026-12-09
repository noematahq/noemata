const SEGMENT_SEPARATORS = new Set(['/', ',']);

/**
 * The prefix shared by every distinct value in `values`, for shortening display
 * text such as captions, legend entries, and axis labels. The prefix ends at a
 * `/` or `,` separator, so a segment is never cut in the middle, and every
 * distinct value keeps a non-blank remainder. Returns `''` when the values have
 * no such prefix, including when there are fewer than two distinct values.
 */
export function sharedLabelPrefix(values: Iterable<string>): string {
  const distinct = [...new Set(values)];
  const first = distinct[0];
  if (first === undefined || distinct.length < 2) {
    return '';
  }
  let common = first.length;
  let shortest = Infinity;
  for (const value of distinct) {
    let length = 0;
    while (length < common && value[length] === first[length]) {
      length++;
    }
    common = length;
    shortest = Math.min(shortest, value.trimEnd().length);
  }
  // Cut back to a separator that leaves every value a non-blank remainder.
  for (let end = Math.min(common, shortest - 1); end > 0; end--) {
    if (SEGMENT_SEPARATORS.has(first[end - 1]!)) {
      return first.slice(0, end);
    }
  }
  return '';
}

/** Returns each label with the prefix shared by the labels removed. */
export function withoutSharedLabelPrefix(labels: readonly string[]): string[] {
  const prefix = sharedLabelPrefix(labels);
  return labels.map((label) => withoutLabelPrefix(label, prefix));
}

/**
 * `value` without `prefix` and the whitespace after it. Returns `value`
 * unchanged when it doesn't start with `prefix` or nothing would remain.
 */
export function withoutLabelPrefix(value: string, prefix: string): string {
  if (prefix === '' || !value.startsWith(prefix)) {
    return value;
  }
  const rest = value.slice(prefix.length).trimStart();
  return rest === '' ? value : rest;
}
