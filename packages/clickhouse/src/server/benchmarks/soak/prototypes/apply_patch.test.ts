import { expect, test } from 'vitest';
import { applyExperimentPatch } from './apply_patch.ts';

const source = 'one\ntwo\nthree\nfour\nfive\nsix\n';
const patch = `--- a/example.ts
+++ b/example.ts
@@ -1,3 +1,3 @@
 one
-two
+TWO
 three
@@ -5,2 +5,3 @@
 five
+between
 six
`;

test('applies separated hunks while preserving untouched lines and the final newline', () => {
  expect(applyExperimentPatch(source, patch)).toBe('one\nTWO\nthree\nfour\nfive\nbetween\nsix\n');
});

test.each([
  ['changed source', 'changed\n' + source, patch],
  ['changed context', source, patch.replace(' three', ' different')],
  ['incorrect hunk length', source, patch.replace('-5,2', '-5,3')],
  ['incorrect output offset', source, patch.replace('+5,3', '+6,3')],
  ['missing hunks', source, '--- a/example.ts\n+++ b/example.ts\n'],
])('rejects %s', (_name, original, invalidPatch) => {
  expect(() => applyExperimentPatch(original, invalidPatch)).toThrow();
});
