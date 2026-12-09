import type { HeapBytes, HeapGraph } from './heap_snapshot.ts';

/**
 * The planned owners of `dev-docs/node-hosts.md`, shortest-lived first: each
 * names what disposing it releases once the owners before it are disposed.
 */
export const PLANNED_OWNERS = {
  workflowRuntimeHost: 'WorkflowRuntimeHost',
  pageRenderHost: 'PageRenderHost',
  resolved: 'FrameStore: resolved tier',
  definitions: 'FrameStore: documents and definition nodes',
  interned: 'interned query nodes',
  rest: 'everything else',
} as const;

export type PlannedOwner = (typeof PLANNED_OWNERS)[keyof typeof PLANNED_OWNERS];

/** A row of the attribution: the classes and variables whose objects own the row's bytes. */
export interface OwnerGroup {
  label: string;
  /** The planned owner that the row's objects belong to. */
  owner: PlannedOwner;
  classes: readonly string[];
  /** Module variables whose values belong to the row, for a store that has no class of its own. */
  variables?: readonly string[];
}

/**
 * The owner groups of workflow engine state, in partition order: the rows of
 * a shorter-lived planned owner come before those of a longer-lived one, and
 * within an owner the classes that other groups hold come before their
 * holders. A row therefore counts what its objects alone still reach once the
 * rows above it are removed.
 *
 * `interned query nodes` are the interning tables of `query_interning_table.ts`:
 * the process table and the table of each frame store, with the entries of
 * their node classes and syntax positions. Their row comes after every node
 * owner, so it counts each interned node that an owner shares with a table. {@link internedFirst} gives the other reading.
 */
export const OWNER_GROUPS: readonly OwnerGroup[] = [
  { label: 'LevelShape', owner: PLANNED_OWNERS.workflowRuntimeHost, classes: ['LevelShape'] },
  {
    label: 'prepared statements',
    owner: PLANNED_OWNERS.workflowRuntimeHost,
    classes: ['PreparedStatement'],
  },
  {
    label: 'instance statements',
    owner: PLANNED_OWNERS.workflowRuntimeHost,
    classes: ['InstanceStatement'],
  },
  {
    label: 'alert machines',
    owner: PLANNED_OWNERS.workflowRuntimeHost,
    classes: ['AlertMachine'],
  },
  {
    label: 'detection steps and instances',
    owner: PLANNED_OWNERS.workflowRuntimeHost,
    classes: [
      'DetectionStepNode',
      'ThresholdInstanceNode',
      'ExtractInstanceNode',
      'ChangesInstanceNode',
      'SeenInstanceNode',
      'ValueChangeInstanceNode',
      'BurnRateInstanceNode',
    ],
  },
  {
    label: 'rest of the workflow instances',
    owner: PLANNED_OWNERS.workflowRuntimeHost,
    classes: ['WorkflowInstanceNode'],
  },
  {
    label: 'view instances',
    owner: PLANNED_OWNERS.workflowRuntimeHost,
    classes: ['ViewInstanceNode'],
  },
  {
    label: 'runtime host and its cache entries',
    owner: PLANNED_OWNERS.workflowRuntimeHost,
    // Without `NodeHostEntry`, which the frame store also builds: an entry of
    // the host leaves with the host that holds it.
    classes: ['HostedWorkflow', 'HostedView', 'WorkflowRuntimeHost'],
  },
  { label: 'page instances', owner: PLANNED_OWNERS.pageRenderHost, classes: ['PageInstanceNode'] },
  { label: 'workflow nodes', owner: PLANNED_OWNERS.resolved, classes: ['WorkflowNode'] },
  {
    label: 'resolved views and resources',
    owner: PLANNED_OWNERS.resolved,
    classes: [
      'ViewInvocationNode',
      'ParameterizedViewRelationNode',
      'ParameterizedViewNode',
      'ResourceNode',
      'ViewExpressionScalarNode',
      'ViewMeasureScalarNode',
      'ViewRelationNode',
      'ViewNode',
      'ResolvedView',
      'ResolvedNodeHost',
    ],
  },
  {
    label: 'definition nodes',
    owner: PLANNED_OWNERS.definitions,
    classes: [
      'WorkflowInvocationNode',
      'WorkflowDefinitionNode',
      'ParameterizedWorkflowDefinitionNode',
      'WorkflowsFileDefinitionNode',
      'ResourceDefinitionNode',
      'ParameterizedResourceDefinitionNode',
      'ResourcesFileDefinitionNode',
      'ConnectorDefinitionNode',
      'ParameterizedConnectorDefinitionNode',
      'ConnectorsFileDefinitionNode',
      'TemplatesFileDefinitionNode',
      'QueryDefinitionNode',
      'PairedQueryDefinitionNode',
      'PageDefinitionNode',
      'ViewScalarsDefinitionNode',
      'ViewTableDefinitionNode',
      'ViewTimeseriesDefinitionNode',
      'ViewParameterizedTableDefinitionNode',
      'ViewImportDefinitionNode',
      'ViewDefinitionNode',
      'ParameterizedViewDefinitionNode',
      'FrameDefinitionNode',
      'DocumentDefinitionNode',
    ],
  },
  {
    label: 'documents',
    owner: PLANNED_OWNERS.definitions,
    classes: [
      'SourceDocument',
      // The document class of a file kind, which `documentKind` declares in its body.
      'KindDocument',
      'OverrideDocument',
      'NotebookCellDocument',
      'SecretDocument',
      'MergedDocument',
    ],
  },
  {
    label: 'interned query nodes',
    owner: PLANNED_OWNERS.interned,
    classes: ['QueryInterningTable', 'InternedEntries'],
  },
  {
    label: 'query templates',
    owner: PLANNED_OWNERS.rest,
    classes: ['QueryTemplate', 'QueryTemplateInstance'],
  },
  { label: 'in-memory plans', owner: PLANNED_OWNERS.rest, classes: ['SharedInMemoryPlan'] },
  { label: 'other caches', owner: PLANNED_OWNERS.rest, classes: ['LRUCache'] },
];

/**
 * `groups` with the rows of the interned query nodes first. In this order an
 * interned node counts in the row of the last owner that reaches it, and the
 * interned row counts only the nodes that no owner reaches.
 */
export function internedFirst(groups: readonly OwnerGroup[]): OwnerGroup[] {
  const interned = (group: OwnerGroup) => group.owner === PLANNED_OWNERS.interned;
  return [...groups.filter(interned), ...groups.filter((group) => !interned(group))];
}

/** The bytes of one owner group in one snapshot. */
export interface AttributionRow {
  label: string;
  owner: PlannedOwner;
  /** Live instances of the group's classes, and values of its variables. */
  objects: number;
  /** Bytes that become unreachable when only this group's instances are removed. */
  exclusive: HeapBytes;
  /**
   * Bytes that become unreachable when this group's instances are removed in
   * addition to the instances of the rows above it. The rows sum to the
   * reachable heap with `other`.
   */
  partition: HeapBytes;
}

/** The attribution of one snapshot. */
export interface Attribution {
  /** The self size of every node reachable from the root over strong edges. */
  reachable: HeapBytes;
  rows: AttributionRow[];
  /** Reachable bytes no group removes: modules, the store's file entries, the engine, and the benchmark. */
  other: HeapBytes;
  /** The bytes of {@link other} by {@link HeapGraph.label}. */
  otherByLabel: Map<string, number>;
}

const NO_BYTES: HeapBytes = { heap: 0, buffers: 0 };

function minus(a: HeapBytes, b: HeapBytes): HeapBytes {
  return { heap: a.heap - b.heap, buffers: a.buffers - b.buffers };
}

/**
 * Attributes the reachable heap of `graph` to `groups`. Each row blocks the
 * group's instances and measures what the root no longer reaches. A byte that
 * several groups reach counts in the exclusive column of none of them, and in
 * the partition column of the last row that cuts its final path.
 */
export function attributeHeap(graph: HeapGraph, groups: readonly OwnerGroup[]): Attribution {
  const reachable = graph.bytes(graph.reachableFromRoot);
  const cumulative = new Uint8Array(graph.nodeCount);
  let previous = NO_BYTES;
  let remaining = graph.reachableFromRoot;
  const rows = groups.map(({ label, owner, classes, variables }): AttributionRow => {
    const { nodes, count: instances } = graph.objectsNamed(new Set(classes));
    let count = instances;
    if (variables !== undefined) {
      const values = graph.variablesNamed(new Set(variables));
      for (let node = 0; node < graph.nodeCount; node++) {
        if (values.nodes[node] === 1 && nodes[node] === 0) {
          nodes[node] = 1;
          count++;
        }
      }
    }
    if (count === 0) {
      return { label, owner, objects: 0, exclusive: NO_BYTES, partition: NO_BYTES };
    }
    const exclusive = graph.bytesLost(graph.reachable(nodes));
    for (let node = 0; node < graph.nodeCount; node++) {
      cumulative[node] |= nodes[node]!;
    }
    remaining = graph.reachable(cumulative);
    const lost = graph.bytesLost(remaining);
    const partition = minus(lost, previous);
    previous = lost;
    return { label, owner, objects: count, exclusive, partition };
  });
  const otherByLabel = new Map<string, number>();
  for (let node = 0; node < graph.nodeCount; node++) {
    if (remaining[node] === 1) {
      const label = graph.label(node);
      otherByLabel.set(label, (otherByLabel.get(label) ?? 0) + graph.selfSize(node));
    }
  }
  return { reachable, rows, other: minus(reachable, previous), otherByLabel };
}

/**
 * The partition bytes of `attribution` summed per planned owner, in the order
 * of {@link PLANNED_OWNERS}. `other` counts in the last owner.
 */
export function bytesByOwner(attribution: Attribution): [owner: PlannedOwner, bytes: HeapBytes][] {
  return Object.values(PLANNED_OWNERS).map((owner) => {
    const bytes =
      owner === PLANNED_OWNERS.rest ? { ...attribution.other } : { heap: 0, buffers: 0 };
    for (const row of attribution.rows) {
      if (row.owner === owner) {
        bytes.heap += row.partition.heap;
        bytes.buffers += row.partition.buffers;
      }
    }
    return [owner, bytes];
  });
}

/** Who holds the instances of a class, and what each of its fields retains. */
export interface ClassBreakdown {
  className: string;
  objects: number;
  /** Bytes that become unreachable when the class's instances are removed. */
  exclusive: HeapBytes;
  /** Instances by a description of their first strong retainer outside the class, most first. */
  holders: [holder: string, count: number][];
  /** Bytes that become unreachable when the instances lose only that field, most heap bytes first. */
  fields: [field: string, bytes: HeapBytes][];
}

/** Constructor names of objects that a holder description looks through to their own holder. */
const CONTAINERS: ReadonlySet<string> = new Set([
  'Object',
  'Array',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'system / Context',
]);

/**
 * An edge name for holder and field descriptions. V8 names the edges from a
 * WeakMap's table and from each key to the value after the key, the value,
 * and the table; they all become `[WeakMap value]`.
 */
function holderEdgeName(graph: HeapGraph, edge: number): string {
  const name = graph.edgeName(edge);
  return name.includes('part of key') ? '[WeakMap value]' : name;
}

/**
 * Appends the edge to a holder path. Indexed edges become `[]`, so holders
 * that differ only by index count together, and V8's internal `elements`
 * and `properties` stores add nothing.
 */
function holderPath(graph: HeapGraph, path: string, edge: number): string {
  const type = graph.edgeType(edge);
  const name = holderEdgeName(graph, edge);
  // Dictionary-mode arrays name their elements as properties.
  if (type === 'element' || type === 'hidden' || /^\d+$/.test(name)) {
    return `${path}[]`;
  }
  return type === 'internal' && (name === 'elements' || name === 'properties')
    ? path
    : `${path}.${name}`;
}

/** How many containers a holder description walks up through. */
const HOLDER_DEPTH = 4;

/**
 * Describes the holders and fields of the instances of `className`. A holder
 * is the first strong retainer that is not an instance of the class, named by
 * its class or closure, or by the path from the nearest one through up to
 * {@link HOLDER_DEPTH} containers.
 */
export function breakDownClass(graph: HeapGraph, className: string): ClassBreakdown {
  const { nodes: instances, count } = graph.objectsNamed(new Set([className]));
  const all = graph.reachableFromRoot;
  const exclusive = count === 0 ? NO_BYTES : graph.bytesLost(graph.reachable(instances));
  /** The first strong retainer of each node the descriptions reach, and the edge from it. */
  const retainer = new Map<number, { from: number; edge: number }>();
  let wanted = new Set<number>();
  for (let node = 0; node < graph.nodeCount; node++) {
    if (instances[node] === 1 && all[node] === 1) {
      wanted.add(node);
    }
  }
  const direct = new Map<number, { from: number; edge: number }>();
  for (let round = 0; round <= HOLDER_DEPTH && wanted.size > 0; round++) {
    const next = new Set<number>();
    for (let node = 0; node < graph.nodeCount; node++) {
      if (all[node] === 0 || (round === 0 && instances[node] === 1)) {
        continue;
      }
      for (const edge of graph.edges(node)) {
        const target = graph.edgeTarget(edge);
        if (!wanted.has(target) || graph.edgeType(edge) === 'weak') {
          continue;
        }
        const map = round === 0 ? direct : retainer;
        if (!map.has(target)) {
          map.set(target, { from: node, edge });
          next.add(node);
        }
      }
    }
    wanted = new Set([...next].filter((node) => !retainer.has(node)));
  }
  // Objects of other classes and closures name a holder; containers, internal
  // arrays, and hidden objects lead to their own holder.
  const describe = (node: number, depth: number): string => {
    const type = graph.type(node);
    const name = graph.name(node);
    if (type === 'closure') {
      return `closure ${name === '' ? '(anonymous)' : name}`;
    }
    const up = retainer.get(node);
    if ((type === 'object' && !CONTAINERS.has(name)) || depth >= HOLDER_DEPTH || up === undefined) {
      return type === 'object' ? name : `(${type}) ${name}`;
    }
    return holderPath(graph, describe(up.from, depth + 1), up.edge);
  };
  const holders = new Map<string, number>();
  for (const [, { from, edge }] of direct) {
    const holder = holderPath(graph, describe(from, 0), edge);
    holders.set(holder, (holders.get(holder) ?? 0) + 1);
  }
  const fieldNames = new Set<string>();
  for (let node = 0; node < graph.nodeCount; node++) {
    if (instances[node] === 1) {
      for (const edge of graph.edges(node)) {
        const type = graph.edgeType(edge);
        if (type !== 'weak' && type !== 'hidden') {
          fieldNames.add(holderEdgeName(graph, edge));
        }
      }
    }
  }
  const fields = [...fieldNames].map((field): [string, HeapBytes] => [
    field,
    graph.bytesLost(
      graph.reachable(
        null,
        (from, edge) => instances[from] === 1 && holderEdgeName(graph, edge) === field,
      ),
    ),
  ]);
  return {
    className,
    objects: count,
    exclusive,
    holders: [...holders].sort((a, b) => b[1] - a[1]),
    fields: fields
      .filter(([, bytes]) => bytes.heap + bytes.buffers > 0)
      .sort((a, b) => b[1].heap - a[1].heap),
  };
}

/**
 * The shortest paths of strong edges from the root to the instances of
 * `className` that stay reachable when the instances of `blockedClassName`
 * are removed. A path lists the label of each retainer with the edge that
 * leaves it, and omits the root.
 */
export function pathsAround(
  graph: HeapGraph,
  className: string,
  blockedClassName: string,
): string[] {
  const targets = graph.objectsNamed(new Set([className])).nodes;
  const within = graph.reachable(graph.objectsNamed(new Set([blockedClassName])).nodes);
  /** The edge that first reached each node, and the node it leaves. */
  const from = new Map<number, { node: number; edge: number }>();
  const queue = [0];
  const paths: string[] = [];
  for (let head = 0; head < queue.length; head++) {
    const node = queue[head]!;
    if (targets[node] === 1) {
      const steps: string[] = [];
      for (let step = from.get(node); step !== undefined; step = from.get(step.node)) {
        if (step.node !== 0) {
          steps.unshift(`${graph.label(step.node)}.${holderEdgeName(graph, step.edge)}`);
        }
      }
      paths.push(steps.join(' → '));
    }
    for (const edge of graph.edges(node)) {
      const target = graph.edgeTarget(edge);
      if (
        graph.edgeType(edge) !== 'weak' &&
        within[target] === 1 &&
        target !== 0 &&
        !from.has(target)
      ) {
        from.set(target, { node, edge });
        queue.push(target);
      }
    }
  }
  return paths;
}
