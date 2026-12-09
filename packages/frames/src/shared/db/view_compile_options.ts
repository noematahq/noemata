import type { DBQueryFilter } from './frame_runtime.ts';

/** What one compile reads besides the view instance, the query and the root context. */
export interface ViewCompileOptions {
  /**
   * The names the statement reads its inline tables as. A statement that
   * reads only such tables compiles to its parsed form (`inlineStatement`).
   * None when absent.
   */
  readonly relations?: ReadonlySet<string>;
  /**
   * The filters a filtered level applies to the scans of the view tables
   * they list (`QueryRenderContext.filtered`): the page's filters. None when
   * absent.
   */
  readonly filters?: readonly DBQueryFilter[];
}

/** The options of a compile whose caller gave none. */
export const NO_COMPILE_OPTIONS: ViewCompileOptions = Object.freeze({});

/** The filters of a compile without any. */
export const NO_FILTERS: readonly DBQueryFilter[] = Object.freeze([]);
