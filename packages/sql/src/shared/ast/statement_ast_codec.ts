import { ASTStaleFragmentError, UnknownASTRegionError } from './ast_errors.ts';
import { ASTFragment } from './ast_fragment.ts';
import type { ASTRegionHolder } from './ast_region_holder.ts';
import type { ASTRegionSender } from './ast_region_sender.ts';
import type { StatementAST } from './statement_ast.ts';

/**
 * A statement AST as a run of a task's flat array.
 *
 * Statement: the region ID, the offset and the generation of the root
 * fragment; the statement's regions (`ast_region_sync.ts`); the number of
 * parameters, followed by each value when the task carries values.
 *
 * The regions are those the statement lists (`StatementAST.regions`). The
 * composer of a statement knows them, and finding them from the root would
 * read every fragment of the statement on the calling thread for each task.
 *
 * @module
 */

/**
 * A decoded statement and the index after its values, where a task that
 * carries more than the statement reads on: an execute task reads its
 * tables there.
 */
export interface ReceivedStatementAST {
  readonly statement: StatementAST;
  readonly end: number;
}

/**
 * Appends `statement` to `message`. With `values` the task carries the value
 * of each parameter; without, it carries their number, for a task that
 * reads no value.
 *
 * @throws ASTRegionDisposedError when a region of the statement is disposed.
 */
export function appendStatementAST(
  message: unknown[],
  transferList: ArrayBuffer[],
  statement: StatementAST,
  sender: ASTRegionSender,
  values: boolean,
): void {
  const { root, parameters } = statement;
  message.push(root.region.id, root.offset, root.generation);
  sender.append(message, transferList, statement.regions);
  message.push(values ? parameters.length : -1 - parameters.length);
  if (values) {
    for (const value of parameters) {
      message.push(value);
    }
  }
}

/**
 * Reads the statement at `at` of `values` through `holder`. The caller
 * passes the statement's regions to `holder.release` when its task ends.
 *
 * A statement sent without parameter values holds the position of each
 * parameter as its value, so a print reports the position of each
 * parameter it names.
 *
 * @throws ASTStaleFragmentError when the root's chunk was freed after the
 * owner made the root's handle.
 * @throws UnknownASTRegionError when the statement does not list the region
 * of its root.
 * @throws ASTSyncError as `ASTRegionHolder.receive`.
 */
export function receiveStatementAST(
  values: readonly unknown[],
  at: number,
  holder: ASTRegionHolder,
): ReceivedStatementAST {
  const regions = holder.receive(values, at + 3);
  const id = values[at] as number;
  let root: ASTFragment;
  try {
    const region = regions.find((candidate) => candidate.id === id);
    if (region === undefined) {
      throw new UnknownASTRegionError(id);
    }
    root = new ASTFragment(region, values[at + 1] as number);
    if (root.generation !== values[at + 2]) {
      throw new ASTStaleFragmentError(id);
    }
  } catch (error) {
    holder.release(regions);
    throw error;
  }
  let cursor = holder.end;
  const count = values[cursor++] as number;
  let parameters: unknown[];
  if (count < 0) {
    parameters = Array.from({ length: -1 - count }, (_value, position) => position);
  } else {
    parameters = values.slice(cursor, cursor + count);
    cursor += count;
  }
  return { statement: { root, regions, parameters }, end: cursor };
}
