import type { LoweringContext } from './lowering_context.ts';
import type { ParseContext } from './parse_context.ts';
import type { QueryCatalogs } from './query_catalogs.ts';
import type { QueryRenderer } from './query_renderer.ts';

/** The inputs of the analysis functions that are not nodes, such as `levelReferences`. */
export interface AnalysisContext extends ParseContext, LoweringContext {
  /**
   * The dialect catalogs analysis reads: aggregate and column-matcher
   * functions, relation arguments, column selections, and macro lowerings.
   * The {@link ParseContext.parser} reads the facts of text the dialect
   * cannot parse.
   */
  readonly catalogs: QueryCatalogs;
  /** The renderer whose spelling of a table name a source analysis compares. */
  readonly renderer: QueryRenderer;
}
