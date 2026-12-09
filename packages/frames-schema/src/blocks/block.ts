import type { ValuesType } from 'utility-types';
import type { ExtractVariant } from '@noemata/std/variant.ts';
import type { Block, BlockId } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
/** A block descriptor keyed by its authored block name. */
export type AbstractBlock = Record<`@block/${string}`, unknown>;

export function block<T extends BlockId>(
  type: T,
  props: ValuesType<ExtractVariant<Block, T>>,
): ExtractVariant<Block, T>;
export function block<T extends Block>(block: T): T;
export function block(...args: [type: BlockId, props: ValuesType<Block>] | [type: Block]): Block {
  if (args.length === 1) {
    return args[0];
  }

  const [type, props] = args;

  return { [type]: props } as Block;
}
