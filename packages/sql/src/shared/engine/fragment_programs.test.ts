import { expect, it } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import type { ASTRegion } from '../ast/ast_region.ts';
import { astChunkOf } from '../ast/ast_words.ts';
import { ASTWriter } from '../ast/ast_writer.ts';
import { createRegionOf } from '../ast/testing/plain_region.ts';
import { FragmentPrograms } from './fragment_programs.ts';

/** A fragment of `region` that holds one string. */
function fragmentOf(region: ASTRegion, text: string) {
  return new ASTWriter(region).fragment((writer) => writer.string(text), null);
}

it('keeps the plans of a statement by its root until the root region is released or frees the root chunk', () => {
  using kept = createRegionOf(false, true);
  using run = createRegionOf(false, false);
  const programs = new FragmentPrograms<string>();
  const root = fragmentOf(kept, 'root');
  const other = fragmentOf(kept, 'other');
  const ofRun = fragmentOf(run, 'run');
  const filed = {
    root: programs.keepStatementPlans(root, 'plans of root'),
    other: programs.keepStatementPlans(other, 'plans of other'),
    // A root of a run's region keeps nothing.
    run: programs.keepStatementPlans(ofRun, 'plans of run'),
  };
  const found = [programs.statementPlans(root), programs.statementPlans(other)];
  // A worker's holder drops its view of the region.
  programs.release(kept.id);
  const released = programs.statementPlans(root);
  programs.keepStatementPlans(root, 'plans of root');
  kept.free(astChunkOf(root.offset));
  const freed = { stale: root.stale, plans: programs.statementPlans(root) };
  // A root that the region writes into the freed chunk has a new generation.
  const rewritten = fragmentOf(kept, 'rewritten');
  const afterFree = {
    sameChunk: astChunkOf(rewritten.offset) === astChunkOf(root.offset),
    plans: programs.statementPlans(rewritten),
  };
  programs[Symbol.dispose]();
  const disposed = programs.keepStatementPlans(rewritten, 'plans of rewritten');

  expect({
    filed,
    found,
    run: programs.statementPlans(ofRun),
    released,
    freed,
    afterFree,
    disposed,
  }).toEqual({
    filed: { root: true, other: true, run: false },
    found: ['plans of root', 'plans of other'],
    run: undefined,
    released: undefined,
    freed: { stale: true, plans: undefined },
    afterFree: { sameChunk: true, plans: undefined },
    disposed: false,
  });
});

it('drops the plans of a freed chunk of a followed region without a later read', async () => {
  using region = createRegionOf(false, true);
  using programs = new FragmentPrograms<object>();
  programs.follow([region]);
  const root = fragmentOf(region, 'root');
  const plans = new WeakRef(new Map<string, string>());
  const kept = programs.keepStatementPlans(root, plans.deref()!);
  region.drop(root);
  region.free(astChunkOf(root.offset));
  await collectGarbage();
  expect({ kept, collected: plans.deref() === undefined }).toEqual({ kept: true, collected: true });
});
