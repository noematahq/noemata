import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { applyExperimentPatch } from './apply_patch.ts';

interface Variant {
  name: string;
  path: string;
  before_sha256: string;
  after_sha256: string;
}
const variants: Variant[] = JSON.parse(
  readFileSync(new URL('./variants.json', import.meta.url), 'utf8'),
);
const selected = process.env.SOAK_VARIANT ?? 'baseline';
const selectedNames =
  selected === 'combined'
    ? ['scope', 'placeholders', 'lookup']
    : selected === 'planning-allocations'
      ? ['requested-bindings', 'expression-identity', 'projection-aliases', 'reference-collection']
      : [selected];
const active = variants.filter(({ name }) => selectedNames.includes(name));
const pending = new Set(active.map(({ name }) => name));
const modules = new Map(
  active.map((variant) => [
    new URL(`../../../../../../../${variant.path}`, import.meta.url).href,
    variant,
  ]),
);
const hash = (source: string) => createHash('sha256').update(source).digest('hex');

/** Isolates experimental source changes to the benchmark child process. */
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    const variant = modules.get(url);
    if (variant === undefined) {
      return result;
    }
    const original = readFileSync(new URL(url), 'utf8');
    assert.equal(hash(original), variant.before_sha256, `${variant.name}: source changed`);
    const patch = readFileSync(new URL(`./${variant.name}.patch`, import.meta.url), 'utf8');
    const source = applyExperimentPatch(original, patch);
    assert.equal(hash(source), variant.after_sha256, `${variant.name}: patch changed`);
    pending.delete(variant.name);
    return { ...result, format: 'module-typescript', source };
  },
});
process.once('beforeExit', () => {
  assert.equal(pending.size, 0, `Unused prototypes: ${[...pending].join(', ')}`);
});
