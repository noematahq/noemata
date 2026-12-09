import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import type { StatementAST } from '@noemata/sql/ast/statement_ast.ts';
import type {
  ComposedLevel,
  ComposedStatement,
  StatementASTOptions,
  StatementHole,
} from '@noemata/sql/composed_statement.ts';
import { NodeContext } from '@noemata/sql/node_context.ts';
import { invocationRootKind, invocationRootShape } from '@noemata/sql/query_invocation_node.ts';
import {
  QuerySyntaxNode,
  type QueryExpressionNode,
  type QueryNode,
} from '@noemata/sql/query_node.ts';
import { ASTComposer, StatementUses, type ComposeOptions } from './ast_compose.ts';
import { composeExpression } from './ast_compose_expressions.ts';
import { composeAny, composeStatement } from './ast_compose_statements.ts';
import { AST_FLAG_UNREADABLE_TEXT } from './ast_flags.ts';

const NO_FRAGMENTS: readonly ASTFragment[] = [];

/** A statement AST composed from a query node; see `ComposedStatement`. */
class ComposedClickHouseStatement implements ComposedStatement {
  readonly statement: StatementAST;
  readonly statementShaped: boolean;
  readonly levels: readonly ComposedLevel[];
  readonly outside: Readonly<Record<string, unknown>> | undefined;
  readonly holes: readonly StatementHole[];
  readonly tables: ReadonlySet<string>;
  readonly written: readonly ASTFragment[];
  readonly #uses: StatementUses;

  constructor(
    statement: StatementAST,
    statementShaped: boolean,
    levels: readonly ComposedLevel[],
    outside: Readonly<Record<string, unknown>> | undefined,
    holes: readonly StatementHole[],
    tables: ReadonlySet<string>,
    written: readonly ASTFragment[],
    uses: StatementUses,
  ) {
    this.statement = statement;
    this.statementShaped = statementShaped;
    this.levels = levels;
    this.outside = outside;
    this.holes = holes;
    this.tables = tables;
    this.written = written;
    this.#uses = uses;
  }

  reopen(): Disposable {
    return this.#uses.reopen();
  }

  /** Closes the statement on each interning table whose kept region it references. */
  [Symbol.dispose](): void {
    this.#uses.close();
  }
}

/**
 * How a composition names the placeholders that the tree leaves free:
 * - `executed`: each takes a hole, a position of the statement's parameter
 *   list, which a binding record at the root of the statement gives it, with
 *   the value of `StatementASTOptions.parameters` for its name. A database
 *   request prints every hole as the placeholder of its position, and the
 *   in-memory engine reads the values by position. `QueryRenderer.ast`
 *   composes this way: its statement is executed and never parsed again.
 * - `named`: each keeps its name, and `StatementASTOptions.parameters` stay
 *   beside the statement under their names. `QueryRenderer.render` composes
 *   this way: its text is parsed again as a fragment of another statement,
 *   or shown, where a free placeholder must keep the name that a context
 *   gives a value under.
 */
export type CompositionNames = 'executed' | 'named';

/**
 * Composes `node` into one fragment of `options.region` and returns it as a
 * statement AST, naming free placeholders as `names` says. A
 * statement-shaped node (a select, a set operation, or text that is in the
 * statement position) composes as a statement; a relation, an expression, a
 * `WITH` entry, a sort or a named window composes in its own position. The
 * caller disposes the result when it has read the statement.
 */
export function composeStatementAST(
  node: QueryNode,
  options: StatementASTOptions,
  names: CompositionNames,
): ComposedStatement {
  const statementShaped = isStatementShaped(node);
  const write = statementShaped ? writeStatement : writeAny;
  return names === 'executed'
    ? executed(options, write, node, statementShaped)
    : composed(options, write, node, statementShaped);
}

/**
 * Composes the expression `node` as an operand inside a statement composes
 * it: a text leaf is written from its ClickHouse parse and not as written.
 */
export function composeExpressionAST(
  node: QueryExpressionNode,
  options: StatementASTOptions,
): ComposedStatement {
  return composed(options, writeExpression, node, false);
}

function composed<N extends QueryNode>(
  options: StatementASTOptions,
  write: (writer: ASTWriter, composition: Composition<N>) => number,
  node: N,
  statementShaped: boolean,
): ComposedStatement {
  const { region } = options;
  // Whether the region holds nothing but what this composition writes.
  const sole = region.empty && !region.kept;
  const writer = new ASTWriter(region);
  const uses = new StatementUses(region);
  try {
    let composer = new ASTComposer(writer, options, uses, null, null);
    let root = writer.fragment(write, { composer, node });
    const collisions = composer.collides();
    if (collisions !== undefined) {
      // A placeholder without a value has the name of a position that a value took.
      // The second fragment leaves that position unused. The fragments of the first
      // composition are freed when the region holds nothing else; in a region that
      // holds other statements they stay unread until the caller resets it.
      if (sole) {
        region.reset();
      }
      const parameters: Record<string, unknown> = { ...options.parameters };
      for (const name of collisions) {
        parameters[name] = undefined;
      }
      const reserving: ComposeOptions = { ...options, parameters };
      composer = new ASTComposer(writer, reserving, uses, null, null);
      root = writer.fragment(write, { composer, node });
    }
    return new ComposedClickHouseStatement(
      { root, regions: uses.regions, parameters: composer.parameters },
      statementShaped,
      composer.levels ?? [],
      composer.options.parameters,
      treeHoles(composer),
      new Set(composer.readTables),
      NO_FRAGMENTS,
      uses,
    );
  } catch (error) {
    uses.close();
    throw error;
  }
}

/**
 * Composes `node` as `composeStatementAST` does in the `executed` mode. The
 * tree is composed without the values of `options.parameters`, so no name
 * reads a value beside the statement. Each free placeholder then takes the
 * next position, in the order of its first occurrence, and a binding record
 * at the root gives the name that position. When the statement holds text
 * that the lexer cannot read, each value of `options.parameters` that no
 * hole takes is a `text` hole, since the text may read it by name.
 */
function executed<N extends QueryNode>(
  options: StatementASTOptions,
  write: (writer: ASTWriter, composition: Composition<N>) => number,
  node: N,
  statementShaped: boolean,
): ComposedStatement {
  const { region, parameters: values } = options;
  // Kept regions drop these fragments individually; interning tables use the list to copy them.
  const writer = ASTWriter.recording(region);
  const uses = new StatementUses(region);
  try {
    const composer = new ASTComposer(
      writer,
      { ...options, parameters: undefined },
      uses,
      null,
      null,
    );
    let root = writer.fragment(write, { composer, node });
    const holes = treeHoles(composer);
    const free = composer.placeholders;
    if (free.length > 0) {
      const names: number[] = [];
      for (const { name, type } of free) {
        const held = values !== undefined && Object.hasOwn(values, name);
        names.push(composer.position(held ? values[name] : undefined, type));
        holes.push({ lookup: { name, type } });
      }
      root = writer.fragment(writeRootBinding, { root, free, positions: names });
    }
    if (values !== undefined && (root.flags & AST_FLAG_UNREADABLE_TEXT) !== 0) {
      for (const name in values) {
        // A name that the text holds with this value already has its hole.
        if (
          !free.some((placeholder) => placeholder.name === name) &&
          composer.named(name, values[name]) === holes.length
        ) {
          holes.push({ text: { name } });
        }
      }
    }
    return new ComposedClickHouseStatement(
      { root, regions: uses.regions, parameters: composer.parameters },
      statementShaped,
      composer.levels ?? [],
      undefined,
      holes,
      new Set(composer.readTables),
      writer.written,
      uses,
    );
  } catch (error) {
    uses.close();
    // The owner of a kept region lists no fragment of a failed composition, so it is dropped here.
    if (region.kept) {
      options.interning.dropFragments(writer.written);
    }
    throw error;
  }
}

/** The holes of the positions that the tree of `composer` took: a `text` hole for a position with a name beside the statement. */
function treeHoles(composer: ASTComposer): StatementHole[] {
  const { names, types } = composer;
  const holes: StatementHole[] = [];
  for (let position = 0; position < names.length; position++) {
    const name = names[position]!;
    holes.push(
      name === null ? { constant: { type: types[position] ?? null } } : { text: { name } },
    );
  }
  return holes;
}

/** The root of an executed statement: `root` with each free placeholder bound to its position. */
interface RootBinding {
  root: ASTFragment;
  free: readonly { readonly name: string }[];
  positions: readonly number[];
}

function writeRootBinding(writer: ASTWriter, { root, free, positions }: RootBinding): number {
  const pairs = writer.list(free.length * 2);
  for (let index = 0; index < free.length; index++) {
    writer.element(pairs, index * 2, writer.string(free[index]!.name));
    writer.element(pairs, index * 2 + 1, writer.integer(positions[index]!));
  }
  return writer.binding(root, pairs);
}

interface Composition<N extends QueryNode = QueryNode> {
  composer: ASTComposer;
  node: N;
}

function writeStatement(_writer: ASTWriter, { composer, node }: Composition): number {
  return composeStatement(composer, node, NodeContext.empty);
}

function writeAny(_writer: ASTWriter, { composer, node }: Composition): number {
  return composeAny(composer, node, NodeContext.empty);
}

function writeExpression(
  _writer: ASTWriter,
  { composer, node }: Composition<QueryExpressionNode>,
): number {
  return composeExpression(composer, node, NodeContext.empty);
}

/** Whether `node` composes as a statement, reading through the invocations at its root. */
function isStatementShaped(node: QueryNode): boolean {
  const shape = invocationRootShape(node);
  if (shape instanceof QuerySyntaxNode) {
    return shape.body.syntax.position === 'statement';
  }
  const kind = invocationRootKind(node);
  return kind === 'select' || kind === 'set_operation' || kind === 'values';
}
