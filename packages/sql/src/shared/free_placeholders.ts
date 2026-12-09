import { NodeKinds } from './node_kinds.ts';
import { visit, type VisitPass } from './node_visit.ts';
import { setFreePlaceholders } from './query_node_base.ts';
import type { QueryNode } from './query_node.ts';
import type { QueryParser } from './query_parser.ts';
import type { QueryRenderer } from './query_renderer.ts';

/** A placeholder a tree reads from the values bound beside it. */
export interface FreePlaceholder {
  readonly name: string;
  /** The type in the dialect's spelling, e.g. `Int64`. */
  readonly type: string;
}

/** The dialect parts that spell a placeholder's type and read a text leaf's placeholders. */
export type FreePlaceholderDialect = Pick<QueryParser, 'syntaxPlaceholders'> &
  Pick<QueryRenderer, 'typeName'>;

/** The placeholders of a tree that holds none. */
const NONE: readonly FreePlaceholder[] = Object.freeze([]);

/** What the walk of one tree carries. */
interface Walk {
  readonly dialect: FreePlaceholderDialect;
  /** The type of each placeholder found, by name, in the order of the first occurrence. */
  readonly found: Map<string, string>;
}

/**
 * Records placeholder nodes, interval placeholders, and the placeholders of
 * unparsed text that the leaf's values do not bind. A parsed leaf is read as
 * its parse. A bound parameter is not visited: its value travels with the
 * tree, under the name the renderer gives it.
 */
const FREE_PLACEHOLDERS: VisitPass<Walk> = {
  name: 'freePlaceholders',
  kinds: NodeKinds.placeholder | NodeKinds.text,
  enter: {
    placeholder: (node, { state }) => {
      add(state, node.body.name, state.dialect.typeName(node.body.type));
    },
    interval_literal: (node, { state }) => {
      if ('placeholder' in node.body) {
        add(state, node.body.placeholder, state.dialect.typeName('uint32'));
      }
    },
    syntax: (node, { state }) => {
      const { syntax, parameters } = node.body;
      for (const placeholder of state.dialect.syntaxPlaceholders(syntax)) {
        if (parameters === undefined || !Object.hasOwn(parameters, placeholder.name)) {
          add(state, placeholder.name, placeholder.type);
        }
      }
    },
  },
};

/** See `QueryNodeBase.freePlaceholders`. */
function freePlaceholders(
  node: QueryNode,
  dialect: FreePlaceholderDialect,
): readonly FreePlaceholder[] {
  const { found } = visit(node, FREE_PLACEHOLDERS, { dialect, found: new Map() });
  if (found.size === 0) {
    return NONE;
  }
  return [...found].map(([name, type]) => ({ name, type }));
}

function add(walk: Walk, name: string, type: string): void {
  if (!walk.found.has(name)) {
    walk.found.set(name, type);
  }
}

setFreePlaceholders(freePlaceholders);
