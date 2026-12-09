import assert from 'node:assert/strict';

/** Applies a single-file unified diff, refusing changed context or hunk lengths. */
export function applyExperimentPatch(source: string, patch: string): string {
  const original = source.split('\n');
  const lines = patch.replace(/\n$/, '').split('\n');
  const output: string[] = [];
  let cursor = 0;
  let hunks = 0;
  for (let index = 0; index < lines.length; index++) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[index]!);
    if (header === null) {
      continue;
    }
    const start = Number(header[1]) - 1;
    assert(start >= cursor, 'Overlapping patch hunks');
    output.push(...original.slice(cursor, start));
    cursor = start;
    assert.equal(output.length, Number(header[3]) - 1, 'New hunk offset changed');
    let removed = 0;
    let added = 0;
    while (index + 1 < lines.length && !lines[index + 1]!.startsWith('@@')) {
      const line = lines[++index]!;
      const kind = line[0];
      assert(kind === ' ' || kind === '-' || kind === '+', 'Unsupported patch line');
      if (kind !== '+') {
        assert.equal(original[cursor++], line.slice(1), 'Patch source changed');
        removed++;
      }
      if (kind !== '-') {
        output.push(line.slice(1));
        added++;
      }
    }
    assert.equal(removed, Number(header[2] ?? 1), 'Old hunk length changed');
    assert.equal(added, Number(header[4] ?? 1), 'New hunk length changed');
    hunks++;
  }
  assert(hunks > 0, 'Patch contains no hunks');
  output.push(...original.slice(cursor));
  return output.join('\n');
}
