import { EMPTY_STRING, NULL } from '@noemata/sql/query_literals.ts';
import { q, type QueryExpressionNode, type QueryBuilder } from '@noemata/sql/query_node.ts';

/** Separator between group values in a key. */
const KEY_SEPARATOR = ',';

const TILDE = q.cached.string('~');

/** Key for an instance with no group values. */
const UNGROUPED_KEY = TILDE;

const SEPARATOR = q.cached.string(KEY_SEPARATOR);
const NULL_COMPONENT = q.cached.string('~null');
const EMPTY_COMPONENT = q.cached.string('~empty');
const ESCAPED_TILDE = q.cached.string('~~');
const ESCAPED_SEPARATOR = q.cached.string(`~${KEY_SEPARATOR}`);
const NULL_LABEL = q.cached.string('NULL');
const QUOTE = q.cached.string('"');

/** Characters escaped inside a quoted label value, in replacement order. */
const LABEL_ESCAPES: ReadonlyArray<readonly [QueryExpressionNode, QueryExpressionNode]> = [
  [q.cached.string('\\'), q.cached.string('\\\\')],
  [QUOTE, q.cached.string('\\"')],
  [q.cached.string('\n'), q.cached.string('\\n')],
];

/**
 * The key encoding of one group value: NULL becomes `~null`, an empty string
 * becomes `~empty`, `~` becomes `~~`, and `,` becomes `~,`.
 */
function keyComponent(build: QueryBuilder, value: QueryExpressionNode): QueryExpressionNode {
  const text = build.call('toString', [value]);
  return build.when(
    [
      { when: build.isNull(value), then: NULL_COMPONENT },
      { when: build.equal(text, EMPTY_STRING), then: EMPTY_COMPONENT },
    ],
    build.call('replaceAll', [
      build.call('replaceAll', [text, TILDE, ESCAPED_TILDE]),
      SEPARATOR,
      ESCAPED_SEPARATOR,
    ]),
  );
}

/**
 * The display form of one group value: NULL becomes `NULL`, and other values
 * are quoted with `\`, `"`, and newlines escaped.
 */
function labelValue(build: QueryBuilder, value: QueryExpressionNode): QueryExpressionNode {
  const escaped = LABEL_ESCAPES.reduce(
    (text, [from, to]) => build.call('replaceAll', [text, from, to]),
    build.call('toString', [value]),
  );
  return build.when(
    [{ when: build.isNull(value), then: NULL_LABEL }],
    build.concat([QUOTE, escaped, QUOTE]),
  );
}

/**
 * Encodes the `columns` values in order, joined by `,`. Returns `~` when
 * `columns` is empty. The columns are a detection's group-by names, and
 * `build` are the builders of the document that names them.
 */
export function groupKey(build: QueryBuilder, columns: readonly string[]): QueryExpressionNode {
  if (columns.length === 0) {
    return UNGROUPED_KEY;
  }
  const components = columns.map((column) => keyComponent(build, build.ident(column)));
  if (components.length === 1) {
    return components[0]!;
  }
  return build.concat(
    components.flatMap((component, index) => (index === 0 ? [component] : [SEPARATOR, component])),
  );
}

/**
 * Formats the `columns` names and values in order as a display label, such as
 * `ServiceName="checkout", Version=NULL`. Returns an empty string when
 * `columns` is empty. The columns are a detection's group-by names, and
 * `build` are the builders of the document that names them.
 */
export function groupLabel(build: QueryBuilder, columns: readonly string[]): QueryExpressionNode {
  if (columns.length === 0) {
    return EMPTY_STRING;
  }
  return build.concat(
    columns.flatMap((column, index) => [
      build.string(`${index === 0 ? '' : ', '}${column}=`),
      labelValue(build, build.ident(column)),
    ]),
  );
}

/**
 * Builds a text expression for an identifying value. The expression yields
 * NULL when the value is NULL or empty.
 */
export function identifyingValue(
  build: QueryBuilder,
  value: QueryExpressionNode,
): QueryExpressionNode {
  const text = build.call('toString', [value]);
  return build.when(
    [
      {
        when: build.or(build.isNull(value), build.equal(text, EMPTY_STRING)),
        then: NULL,
      },
    ],
    text,
  );
}
