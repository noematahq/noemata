import type { SQLPlaceholder } from '../placeholders.ts';
import type { QueryObject } from '../query_fragment.ts';
import type { QueryInterningTable } from '../query_interning_table.ts';
import type { QueryNode, RenderedQuery } from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryRenderer } from '../query_renderer.ts';

/** A compiled query tree and its bound view parameters. */
export interface CompiledQuery {
  node: QueryNode;
  parameters: Readonly<Record<string, unknown>>;
  /**
   * The interning table whose chain stores the interned nodes of `node`: the
   * table of the builders that the compile built with (`ViewSpec.build.layer`),
   * which is the table of the frame store that holds the view. A render of
   * the tree passes it as `QueryRenderOptions.interning`, so the dialect
   * keeps the AST fragments of the tree's closed nodes in that table's
   * region. A statement that code builds with no store, such as a compile
   * against the view without a frame, an alert retirement or a standalone
   * runtime, holds the process table (`q.process`).
   */
  interning: QueryInterningTable;
}

/** The placeholders of a statement's SQL. */
interface StatementPlaceholders {
  readonly list: readonly SQLPlaceholder[];
  readonly referenced: ReadonlySet<string>;
  /** Whether the dialect found no placeholder in SQL that has a brace. */
  readonly unreadable: boolean;
}

/**
 * A compiled statement's rendered SQL and the parameters its tree binds.
 * The placeholders are those the renderer recorded, or a scan of the SQL
 * when parameters are first bound and the renderer recorded none.
 */
export class RenderedStatement {
  readonly query: RenderedQuery;
  #placeholders: StatementPlaceholders | undefined;

  constructor(query: RenderedQuery) {
    this.query = query;
  }

  /**
   * Returns whether rendering the tree beside `parameters` preserves this
   * statement's SQL. The renderer reads the bound names only to keep a tree
   * parameter from taking one of them.
   */
  rendersBeside(parameters: Readonly<Record<string, unknown>>): boolean {
    for (const name in this.query.parameters) {
      if (Object.hasOwn(parameters, name)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Returns this SQL with bound values referenced by its placeholders. If the
   * dialect cannot scan placeholders in SQL containing a brace, all bound
   * values are included. Tree parameters override bound values.
   */
  bind(parameters: Readonly<Record<string, unknown>>, parser: QueryParser): QueryObject {
    const entries = Object.entries(parameters);
    if (entries.length === 0) {
      return this.query;
    }
    const { referenced, unreadable } = this.#scan(parser);
    const bound = unreadable ? entries : entries.filter(([name]) => referenced.has(name));
    if (bound.length === 0) {
      return this.query;
    }
    return {
      sql: this.query.sql,
      parameters: { ...Object.fromEntries(bound), ...this.query.parameters },
    };
  }

  /** The placeholders of this statement's SQL, in source order, scanned once. */
  placeholders(parser: QueryParser): readonly SQLPlaceholder[] {
    return this.#scan(parser).list;
  }

  #scan(parser: QueryParser): StatementPlaceholders {
    if (this.#placeholders === undefined) {
      const found = this.query.placeholders ?? parser.scanPlaceholders(this.query.sql);
      this.#placeholders = {
        list: found,
        referenced: new Set(found.map((placeholder) => placeholder.name)),
        unreadable: found.length === 0 && this.query.sql.includes('{'),
      };
    }
    return this.#placeholders;
  }
}

/**
 * Renders a compiled query and binds values for its SQL placeholders, for
 * text that is parsed again or shown (`QueryRenderer.render`). The node
 * renders again beside the compiled parameters when a tree parameter has
 * the name of one, which gives the tree parameter another name.
 */
export function renderCompiledQuery(
  compiled: CompiledQuery,
  dialect: QueryParser & QueryRenderer,
): QueryObject {
  const { node, parameters, interning } = compiled;
  let statement = new RenderedStatement(dialect.render(node, { interning }));
  if (!statement.rendersBeside(parameters)) {
    statement = new RenderedStatement(dialect.render(node, { parameters, interning }));
  }
  return statement.bind(parameters, dialect);
}
