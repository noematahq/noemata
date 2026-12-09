import { describe, expect, it } from 'vitest';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { encodeAST } from './ast_encode.ts';
import { parseExpression } from './parser.ts';
import { print } from './print.ts';
import { printASTFragment } from './print_ast.ts';
import { acquireScratchRegion, releaseScratchRegion } from './scratch_region.ts';
import { ScratchRegionOrderError } from './scratch_region_errors.ts';

describe('scratch regions', () => {
  it('keep at most 256 KiB of buffers after a print that needed more', () => {
    const region = acquireScratchRegion();
    const large = `x IN (${Array.from({ length: 60_000 }, (_, index) => `'value ${index}'`).join(', ')})`;
    const fragment = encodeAST(new ASTWriter(region), parseExpression(large));
    const held = region.bytes;
    releaseScratchRegion(region);
    const again = acquireScratchRegion();
    const text = printASTFragment(encodeAST(new ASTWriter(again), parseExpression('a + 1')), {
      pretty: false,
    });
    releaseScratchRegion(again);
    expect({
      held: held > 1024 * 1024,
      stale: fragment.stale,
      same: again === region,
      kept: region.bytes <= 256 * 1024,
      text,
    }).toEqual({ held: true, stale: true, same: true, kept: true, text: 'a + 1' });
  });

  it('serve one print per nesting depth, reset at the release and reused by the next print', () => {
    const outer = acquireScratchRegion();
    const fragment = encodeAST(new ASTWriter(outer), parseExpression('a + 1'));
    const inner = acquireScratchRegion();
    // A print that starts while two regions are held takes a third and leaves the held ones as they are.
    const nested = print(parseExpression('b * 2'));
    const held = printASTFragment(fragment, { pretty: false });
    expect(() => releaseScratchRegion(outer)).toThrow(ScratchRegionOrderError);
    releaseScratchRegion(inner);
    releaseScratchRegion(outer);
    const again = acquireScratchRegion();
    const second = acquireScratchRegion();
    releaseScratchRegion(second);
    releaseScratchRegion(again);
    expect({
      nested,
      held,
      distinct: inner !== outer,
      stale: fragment.stale,
      reused: [again === outer, second === inner],
    }).toEqual({
      nested: 'b * 2',
      held: 'a + 1',
      distinct: true,
      stale: true,
      reused: [true, true],
    });
  });
});
