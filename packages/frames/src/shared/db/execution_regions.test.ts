import { expect, it } from 'vitest';
import { AST_RESET_KEPT_BYTES, astRegionBytes } from '@noemata/sql/ast/ast_region.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { ExecutionRegions } from './execution_regions.ts';

it('gives each execution in progress its own region and writes a released region again', () => {
  const regions = new ExecutionRegions();
  const first = regions.acquire();
  const second = regions.acquire();
  const fragment = new ASTWriter(first).fragment((draft) => draft.string('a'), null);
  regions.release(first);
  const third = regions.acquire();
  expect({
    distinct: first !== second,
    kept: [first.kept, second.kept],
    staleAfterRelease: fragment.stale,
    reused: third === first,
    next: regions.acquire() !== second,
  }).toEqual({
    distinct: true,
    kept: [false, false],
    staleAfterRelease: true,
    reused: true,
    next: true,
  });
});

it('keeps at most the reset cap of buffers of a region that held a statement of several megabytes', () => {
  const regions = new ExecutionRegions();
  const region = regions.acquire();
  new ASTWriter(region).fragment((draft) => draft.string('x'.repeat(3_000_000)), null);
  const held = region.bytes;
  regions.release(region);
  expect({
    held: held > 4 * AST_RESET_KEPT_BYTES,
    kept: region.bytes <= AST_RESET_KEPT_BYTES,
    reused: regions.acquire() === region,
  }).toEqual({ held: true, kept: true, reused: true });
});

it('disposes its free regions when it is disposed, and a region released afterwards at its release', () => {
  const base = astRegionBytes(false);
  const regions = new ExecutionRegions();
  const free = regions.acquire();
  const held = regions.acquire();
  for (const region of [free, held]) {
    new ASTWriter(region).fragment((draft) => draft.string('a'), null);
  }
  regions.release(free);
  const counted = astRegionBytes(false) - base;
  regions[Symbol.dispose]();
  const afterDispose = { free: free.disposed, held: held.disposed };
  regions.release(held);
  expect({
    counted: counted > 0,
    afterDispose,
    released: held.disposed,
    remaining: astRegionBytes(false) - base,
  }).toEqual({
    counted: true,
    afterDispose: { free: true, held: false },
    released: true,
    remaining: 0,
  });
});
