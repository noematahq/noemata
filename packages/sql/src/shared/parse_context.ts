import type { InvocationParse } from './query_invocation_node.ts';
import type { QueryParser } from './query_parser.ts';

/** The inputs of a node's `parse` that are not nodes. */
export interface ParseContext {
  /** The dialect parser that reads the text leaves. */
  readonly parser: QueryParser;
  /**
   * The invocation whose prepared body the parse is reading, innermost
   * first; absent outside a prepared body. A slot that the parse reaches
   * parses the argument of the entered invocation that declares it.
   */
  readonly invocation?: InvocationParse;
}
