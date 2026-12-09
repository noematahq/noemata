import { writeFile } from 'node:fs/promises';

const NODE_TYPES = [
  'hidden',
  'array',
  'string',
  'object',
  'code',
  'closure',
  'native',
  'synthetic',
];
const EDGE_TYPES = ['context', 'element', 'property', 'internal', 'hidden', 'shortcut', 'weak'];

/** A node of a {@link writeSyntheticSnapshot} graph; node 0 is the root. */
export interface SyntheticNode {
  type: string;
  name: string;
  size: number;
  edges: { type: string; name: string | number; to: number }[];
}

/**
 * Writes `nodes` to `path` in the line layout of a V8 `.heapsnapshot` file.
 * Node IDs are `index * 2 + 1`, as V8 gives heap objects odd IDs.
 */
export async function writeSyntheticSnapshot(
  path: string,
  nodes: readonly SyntheticNode[],
): Promise<void> {
  const strings: string[] = [];
  const string = (value: string) => {
    const index = strings.indexOf(value);
    return index === -1 ? strings.push(value) - 1 : index;
  };
  const nodeFields = [
    'type',
    'name',
    'id',
    'self_size',
    'edge_count',
    'trace_node_id',
    'detachedness',
  ];
  const nodeRows = nodes.map((node, index) => [
    NODE_TYPES.indexOf(node.type),
    string(node.name),
    index * 2 + 1,
    node.size,
    node.edges.length,
    0,
    0,
  ]);
  const edgeRows = nodes.flatMap((node) =>
    node.edges.map((edge) => [
      EDGE_TYPES.indexOf(edge.type),
      typeof edge.name === 'number' ? edge.name : string(edge.name),
      edge.to * nodeFields.length,
    ]),
  );
  const header = {
    meta: {
      node_fields: nodeFields,
      node_types: [NODE_TYPES, 'string', 'number', 'number', 'number', 'number', 'number'],
      edge_fields: ['type', 'name_or_index', 'to_node'],
      edge_types: [EDGE_TYPES, 'string_or_number', 'node'],
    },
    node_count: nodes.length,
    edge_count: edgeRows.length,
    trace_function_count: 0,
  };
  const lines = [
    `{"snapshot":${JSON.stringify(header)},`,
    `"nodes":[${nodeRows.map((row) => row.join(',')).join('\n,')}],`,
    `"edges":[${edgeRows.map((row) => row.join(',')).join('\n,')}],`,
    '"trace_function_infos":[],',
    '"trace_tree":[],',
    '"samples":[],',
    '"locations":[],',
    `"strings":[${strings.map((value) => JSON.stringify(value)).join(',\n')}]}`,
  ];
  await writeFile(path, `${lines.join('\n')}\n`);
}
