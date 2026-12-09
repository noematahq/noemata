import { writeFile } from 'node:fs/promises';
import { parseExpressionSyntax, parseStatementSyntax } from '@noemata/clickhouse-sql/parser.ts';
import type { CompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import { statementQuery } from '@noemata/frames/shared/db/instance_statement.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { QueryNodeKeyError } from '@noemata/sql/query_node_key_error.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeAccounting,
} from '@noemata/sql/node_accounting.ts';
import {
  queryNodeHTML,
  type QueryNodeGroup,
  type QueryNodeMark,
  type QueryNodeSection,
} from '@noemata/sql/query_node_html.ts';

/** One compile a {@link StatementRecording} recorded. */
interface RecordedCompile {
  /** The occurrence, from 0. */
  readonly tick: number;
  readonly query: QueryNode;
  readonly compiled: CompiledQuery;
  readonly dialect: QueryDialect;
}

/**
 * The occurrence, from 0, that a page compares against: the second run. The
 * first run reads no state of an earlier run, so its statements can differ
 * from every later run's.
 */
const PREVIOUS = 1;
/** The occurrence, from 0, whose statements a page prints: the run after {@link PREVIOUS}. */
const CURRENT = PREVIOUS + 1;
/** The run number of {@link PREVIOUS}, from 1. */
const PREVIOUS_RUN = `run ${PREVIOUS + 1}`;
/** The run number of {@link CURRENT}, from 1. */
const CURRENT_RUN = `run ${CURRENT + 1}`;
/** The runs before {@link CURRENT}. */
const EARLIER_RUNS = `runs 1 to ${CURRENT}`;

/**
 * The compiled statements of one workflow in the occurrences up to
 * {@link CURRENT}. The worker sets {@link tick} before each occurrence and
 * runs the occurrence on the engine {@link engine} returns.
 */
export class StatementRecording {
  readonly compiles: RecordedCompile[] = [];
  /** The occurrence the next compiles belong to, from 0. */
  tick = 0;

  /** `engine`, recording each statement it compiles. */
  engine(engine: DBEngine): DBEngine {
    return {
      ...engine,
      compileStatement: (instance, statement, context, options) => {
        const compiled = engine.compileStatement(instance, statement, context, options);
        if (this.tick <= CURRENT) {
          this.compiles.push({
            tick: this.tick,
            query: statementQuery(statement),
            compiled,
            dialect: engine.queryDialect,
          });
        }
        return compiled;
      },
    };
  }
}

/** A recorder of the query nodes constructed while it is enabled, and of nothing else. */
class ConstructedNodes extends NodeAccounting {
  readonly #nodes: Set<QueryNode>;

  constructor(nodes: Set<QueryNode>) {
    super();
    this.#nodes = nodes;
  }

  override recordNode(node: QueryNodeBase<string, unknown>): void {
    // The constructor of every query node reports it.
    this.#nodes.add(node as QueryNode);
  }

  override recordPath(): void {
    // Only constructions are recorded.
  }

  override recordAstNode(): void {
    // Only constructions are recorded.
  }

  override recordParse(): void {
    // Only constructions are recorded.
  }

  override recordCall(): void {
    // Only constructions are recorded.
  }

  override recordSubstitution(): void {
    // Only constructions are recorded.
  }
}

/**
 * The result of `work`, adding to `nodes` each query node constructed while
 * it runs; `work` alone when `nodes` is `null`. The worker records the nodes
 * the workflow documents and their views hold once they load.
 */
export async function constructedDuring<T>(
  nodes: Set<QueryNode> | null,
  work: () => Promise<T>,
): Promise<T> {
  if (nodes === null) {
    return await work();
  }
  enableNodeAccounting(new ConstructedNodes(nodes));
  try {
    return await work();
  } finally {
    disableNodeAccounting();
  }
}

/** The query nodes constructed while the worker loaded the workflow documents and their views. */
export interface LoadedNodes {
  /**
   * The nodes constructed while the store parsed and listed the workflows,
   * and while each definition lowered its detection, which it keeps.
   */
  readonly definition: Set<QueryNode>;
  /** The nodes constructed while the store resolved the workflows' views. */
  readonly view: Set<QueryNode>;
}

/** The recorded compiles of one workflow and the detector kind it stands for. */
export interface RecordedWorkflow {
  readonly kind: string;
  readonly name: string;
  readonly compiles: StatementRecording;
  /**
   * The recorded compiles of other workflows of the kind: a node that one of
   * them also holds is shared, such as a module template's body.
   */
  readonly peers: StatementRecording[];
}

/**
 * Where a node of a printed statement comes from, from the most shared
 * origin to the least, and the `rebuilt` flag of a node that
 * {@link CURRENT} built again. The flag's style comes last, so a rebuilt node shows its color.
 */
const ORIGINS: readonly QueryNodeMark[] = [
  {
    name: 'definition',
    label: 'definition',
    description:
      'definition: constructed with the workflow definition, as its parse or its detection lowered to query nodes, which the definition keeps',
    color: '#16a34a',
  },
  {
    name: 'view',
    label: 'view',
    description: "view: constructed while the workflow's view resolved",
    color: '#0284c7',
  },
  {
    name: 'cached',
    label: 'cached',
    description:
      'cached: built by a cached constructor, such as authored syntax, the view, or a module constant',
    color: '#94a3b8',
  },
  {
    name: 'shared',
    label: 'shared',
    description:
      "shared: the same uncached node in both runs' input and in another recorded workflow of the kind, such as a module template's body",
    color: '#0d9488',
  },
  {
    name: 'per-workflow',
    label: 'per workflow',
    description:
      "per workflow: the same uncached node in both runs' input that no other workflow holds, such as the plan's",
    color: '#7c3aed',
  },
  {
    name: 'earlier',
    label: 'earlier run',
    description: `earlier run: only in the input of ${EARLIER_RUNS}`,
    color: '#c026d3',
  },
  {
    name: 'earlier-compile',
    label: 'earlier compile',
    description: `earlier compile: built by the compile of one of ${EARLIER_RUNS}, such as an interned compiled tree`,
    color: '#ca8a04',
  },
  {
    name: 'current',
    label: CURRENT_RUN,
    description: `${CURRENT_RUN}: only in ${CURRENT_RUN}'s input`,
    color: '#ea580c',
  },
  {
    name: 'current-compile',
    label: `${CURRENT_RUN} compile`,
    description: `${CURRENT_RUN} compile: built by ${CURRENT_RUN}'s compile`,
    color: '#92400e',
  },
  {
    name: 'rebuilt',
    label: 'rebuilt',
    description: `rebuilt: a ${CURRENT_RUN} node with the key of a node of ${PREVIOUS_RUN}, which ${CURRENT_RUN} built again; a ${CURRENT_RUN} node without it holds a value of this run, such as an invocation over its window`,
    color: '#dc2626',
  },
];

/**
 * Writes `path` and the page beside it with `-ast` before `.html`: for each
 * workflow, each statement occurrence {@link CURRENT} compiles, as the run passes
 * it in and as the compiled statement the run executes. Both trees mark each
 * node with its origin ({@link ORIGINS}): a node `loaded` constructed with
 * the definition or the view, a cached node, an uncached node of both runs'
 * input that another workflow shares or that only this workflow holds, a
 * node of an earlier run's input, or a node a compile built. A node of the
 * later run with the key of a node of the earlier is also marked rebuilt.
 * The `-ast` page also shows the ClickHouse tree that each node's printed SQL
 * parses to.
 */
export async function writeStatementPages(
  path: string,
  workflows: readonly RecordedWorkflow[],
  loaded: LoadedNodes,
): Promise<void> {
  const groups = workflows.map((workflow) => workflowGroup(workflow, loaded));
  const dialect = workflows.flatMap((workflow) => workflow.compiles.compiles)[0]?.dialect;
  const texts = new Map<QueryNode, string | undefined>();
  const text = (node: QueryNode): string | undefined => {
    if (!texts.has(node)) {
      let rendered: string | undefined;
      try {
        rendered = dialect?.render(node).sql;
      } catch {
        // A node that reads a slot or a measure renders no text on its own.
        rendered = undefined;
      }
      texts.set(node, rendered);
    }
    return texts.get(node);
  };
  /** The ClickHouse tree of `node`'s text, parsed as a statement or else as an expression. */
  const tree = (node: QueryNode): unknown => {
    const sql = text(node);
    if (sql === undefined) {
      return undefined;
    }
    const statement = parseStatementSyntax(sql);
    if ('tree' in statement) {
      return statement.tree;
    }
    const expression = parseExpressionSyntax(sql);
    return 'tree' in expression ? expression.tree : undefined;
  };
  const page = (ast: boolean) =>
    queryNodeHTML(
      {
        title: ast ? 'Detector statements, with ClickHouse trees' : 'Detector statements',
        description: `The first workflow of each detector kind in a fleet replay: each statement ${CURRENT_RUN} passes to the compile, and the compiled statement the run executes, against ${PREVIOUS_RUN}. Every node is marked with its origin: constructed with the definition or the view, or later, against up to eight other workflows of the kind for shared nodes. A ${CURRENT_RUN} node is also marked rebuilt when ${PREVIOUS_RUN} had a node with its key.`,
        marks: ORIGINS,
        groups,
      },
      {
        text,
        cachedBadge: false,
        ...(ast && {
          carried: tree,
          carriedLabel: 'ClickHouse tree of the printed SQL',
        }),
      },
    );
  await Promise.all([
    writeFile(path, page(false)),
    writeFile(path.replace(/(\.html)?$/, '-ast.html'), page(true)),
  ]);
}

/** The sections of one workflow: each statement of {@link CURRENT}, as passed in and as compiled. */
function workflowGroup(workflow: RecordedWorkflow, loaded: LoadedNodes): QueryNodeGroup {
  const { compiles } = workflow.compiles;
  const peers = new Set<QueryNode>();
  for (const peer of workflow.peers) {
    for (const recorded of peer.compiles) {
      for (const node of [...reach(recorded.query), ...reach(recorded.compiled.node)]) {
        peers.add(node);
      }
    }
  }
  const first = compiles.filter((recorded) => recorded.tick === PREVIOUS);
  const second = compiles.filter((recorded) => recorded.tick === CURRENT);
  const earlier = new Set<QueryNode>();
  for (const recorded of compiles) {
    if (recorded.tick < CURRENT) {
      for (const node of reach(recorded.query)) {
        earlier.add(node);
      }
    }
  }
  const sections = second.flatMap((recorded, index): QueryNodeSection[] => {
    // The earlier run's compile of the same body, in the order the runs compile
    // them, or of a body with the same key when the run built its body again.
    const body = bodyOf(recorded.query);
    const repeat = second.slice(0, index).filter((other) => bodyOf(other.query) === body).length;
    const bodyKey = keyOf(body);
    const previous =
      first.filter((other) => bodyOf(other.query) === body)[repeat] ??
      (bodyKey === undefined
        ? undefined
        : first.find((other) => keyOf(bodyOf(other.query)) === bodyKey));
    const before = previous === undefined ? new Set<QueryNode>() : reach(previous.query);
    const compiledBefore =
      previous === undefined ? new Set<QueryNode>() : reach(previous.compiled.node);
    const runs: RunNodes = {
      before,
      after: reach(recorded.query),
      earlier,
      compiledBefore,
      keysBefore: new Set([...before, ...compiledBefore].flatMap((node) => keyOf(node) ?? [])),
      peers,
      loaded,
    };
    const marks = (node: QueryNode): readonly string[] => origin(node, runs);
    const sql = statementText(recorded);
    const where = /__emit/.test(sql)
      ? 'emit, in memory'
      : /__inline/.test(sql)
        ? 'in memory'
        : 'ClickHouse';
    const name = `${index + 1}. ${where} statement`;
    const excerpt = sql.length > 200 ? `${sql.slice(0, 200)}…` : sql;
    return [
      {
        title: `${name}: as ${CURRENT_RUN} passes it in`,
        description: excerpt,
        node: recorded.query,
        marks,
      },
      {
        title: `${name}: as ${CURRENT_RUN} executes it`,
        node: recorded.compiled.node,
        marks,
      },
    ];
  });
  return {
    title: workflow.kind,
    description: `${workflow.name}: ${second.length} statements in ${CURRENT_RUN}.`,
    sections,
  };
}

/** The nodes of one statement in the two runs, which {@link origin} reads. */
interface RunNodes {
  /** The nodes of the earlier run's input. */
  readonly before: ReadonlySet<QueryNode>;
  /** The nodes of the later run's input. */
  readonly after: ReadonlySet<QueryNode>;
  /** The nodes of the input of every run before the later run. */
  readonly earlier: ReadonlySet<QueryNode>;
  /** The nodes of the earlier run's compiled statement. */
  readonly compiledBefore: ReadonlySet<QueryNode>;
  /** The exact keys of the nodes of the earlier run's input and compiled statement. */
  readonly keysBefore: ReadonlySet<string>;
  /** The nodes of the other recorded workflows of the kind. */
  readonly peers: ReadonlySet<QueryNode>;
  /** The nodes constructed while the documents loaded. */
  readonly loaded: LoadedNodes;
}

/** The marks of `node` ({@link ORIGINS}): its origin, and `rebuilt` for a node of the later run whose key the earlier run had. */
function origin(node: QueryNode, runs: RunNodes): readonly string[] {
  if (runs.loaded.definition.has(node)) {
    return ['definition'];
  }
  if (runs.loaded.view.has(node)) {
    return ['view'];
  }
  if (QueryNodeBase.internedLevel(node) > 0) {
    return ['cached'];
  }
  if (runs.before.has(node) && runs.after.has(node)) {
    return [runs.peers.has(node) ? 'shared' : 'per-workflow'];
  }
  if (runs.earlier.has(node) && !runs.after.has(node)) {
    return ['earlier'];
  }
  if (runs.compiledBefore.has(node)) {
    return ['earlier-compile'];
  }
  const built = runs.after.has(node) ? 'current' : 'current-compile';
  const key = keyOf(node);
  return key !== undefined && runs.keysBefore.has(key) ? [built, 'rebuilt'] : [built];
}

/** The exact key of `node`, or `undefined` for a node whose body has none. */
function keyOf(node: QueryNode): string | undefined {
  try {
    return node.exactKey;
  } catch (error) {
    if (QueryNodeKeyError.is(error)) {
      return undefined;
    }
    throw error;
  }
}

/** The SQL of a recorded compile, or `''` when its statement does not render. */
function statementText(recorded: RecordedCompile): string {
  try {
    return renderCompiledQuery(recorded.compiled, recorded.dialect).sql;
  } catch {
    return '';
  }
}

/** The prepared body an invocation binds, or the statement itself. */
function bodyOf(query: QueryNode): QueryNode {
  return QueryInvocationNode.is(query) ? query.prepared : query;
}

/** Every node at or under `root`, reading invocations through their prepared bodies and arguments. */
function reach(root: QueryNode): Set<QueryNode> {
  const seen = new Set<QueryNode>();
  const walk = (value: unknown): void => {
    if (value instanceof QueryNodeBase) {
      const node = value as QueryNode;
      if (seen.has(node)) {
        return;
      }
      seen.add(node);
      if (QueryInvocationNode.is(node)) {
        walk(node.prepared);
        node.arguments.forEach(walk);
        return;
      }
      walk(node.body);
    } else if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (value !== null && typeof value === 'object') {
      const proto = Object.getPrototypeOf(value) as unknown;
      if (proto === Object.prototype || proto === null) {
        Object.values(value).forEach(walk);
      }
    }
  };
  walk(root);
  return seen;
}
