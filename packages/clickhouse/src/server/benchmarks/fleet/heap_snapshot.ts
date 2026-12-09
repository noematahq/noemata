import { createReadStream } from 'node:fs';

/** The `snapshot` header of a V8 `.heapsnapshot` file. */
interface SnapshotHeader {
  meta: {
    node_fields: string[];
    node_types: [string[], ...unknown[]];
    edge_fields: string[];
    edge_types: [string[], ...unknown[]];
  };
  node_count: number;
  edge_count: number;
}

/** The sections of a V8 heap snapshot that {@link HeapGraph} reads. */
export interface HeapSnapshotData {
  snapshot: SnapshotHeader;
  nodes: Uint32Array;
  edges: Uint32Array;
  strings: string[];
}

/**
 * Reads a `.heapsnapshot` file section by section. A snapshot of a
 * multi-gigabyte heap exceeds the largest string V8 can build, so the reader
 * parses the number arrays into typed arrays and the string table one string
 * at a time.
 */
export async function readHeapSnapshot(path: string): Promise<HeapSnapshotData> {
  type Section = 'header' | 'key' | 'numbers' | 'strings' | 'skip';
  let section: Section = 'header';
  let header = '';
  let key = '';
  let snapshot: SnapshotHeader | null = null;
  let nodes: Uint32Array | null = null;
  let edges: Uint32Array | null = null;
  const strings: string[] = [];
  let target: Uint32Array | null = null;
  let at = 0;
  let value = 0;
  let digits = false;
  let inString = false;
  let escaped = false;
  let hasEscape = false;
  let piece = '';
  const input = createReadStream(path, { encoding: 'utf8', highWaterMark: 2 ** 20 });
  for await (const chunk of input as AsyncIterable<string>) {
    for (let i = 0; i < chunk.length; i++) {
      const code = chunk.charCodeAt(i);
      if (section === 'header') {
        // The first line holds `{"snapshot":{…},`.
        if (code === 10) {
          snapshot = (JSON.parse(`${header.replace(/,\s*$/, '')}}`) as { snapshot: SnapshotHeader })
            .snapshot;
          section = 'key';
        } else {
          header += chunk[i];
        }
      } else if (section === 'key') {
        key += chunk[i];
        if (code === 91) {
          const name = /"(\w+)":\[$/.exec(key)?.[1];
          if (name === 'nodes') {
            nodes = new Uint32Array(snapshot!.node_count * snapshot!.meta.node_fields.length);
            target = nodes;
            section = 'numbers';
          } else if (name === 'edges') {
            edges = new Uint32Array(snapshot!.edge_count * snapshot!.meta.edge_fields.length);
            target = edges;
            section = 'numbers';
          } else if (name === 'strings') {
            section = 'strings';
          } else {
            section = 'skip';
          }
          key = '';
          at = 0;
        }
      } else if (section === 'numbers') {
        if (code >= 48 && code <= 57) {
          value = value * 10 + code - 48;
          digits = true;
        } else {
          if (digits) {
            if (value > 0xffff_ffff) {
              throw new RangeError(`Snapshot value ${value} exceeds 32 bits`);
            }
            target![at++] = value;
            value = 0;
            digits = false;
          }
          if (code === 93) {
            if (at !== target!.length) {
              throw new Error(`Snapshot array holds ${at} values, expected ${target!.length}`);
            }
            section = 'skip';
          }
        }
      } else if (section === 'strings') {
        if (inString) {
          if (escaped) {
            escaped = false;
          } else if (code === 92) {
            escaped = true;
            hasEscape = true;
          } else if (code === 34) {
            strings.push(hasEscape ? (JSON.parse(`"${piece}"`) as string) : piece);
            piece = '';
            hasEscape = false;
            inString = false;
            continue;
          }
          piece += chunk[i];
        } else if (code === 34) {
          inString = true;
        } else if (code === 93) {
          section = 'skip';
        }
      } else if (code === 10) {
        section = 'key';
      }
    }
  }
  if (snapshot === null || nodes === null || edges === null || strings.length === 0) {
    throw new Error(`Incomplete heap snapshot ${path}`);
  }
  return { snapshot, nodes, edges, strings };
}

/** Matches the name V8 gives the edge from an ephemeron table to a value it holds. */
const EPHEMERON = /part of key \(.*? @(\d+)\) -> value \(.*? @(\d+)\) pair in .*?\(table @(\d+)\)/;

/**
 * The object graph of a heap snapshot. Node and edge indexes are ordinals:
 * node `n` starts at `n * nodeFields` of the snapshot's node array.
 */
export class HeapGraph {
  readonly nodeCount: number;
  readonly #nodes: Uint32Array;
  readonly #edges: Uint32Array;
  readonly #strings: string[];
  readonly #nodeFields: number;
  readonly #edgeFields: number;
  readonly #typeField: number;
  readonly #nameField: number;
  readonly #selfSizeField: number;
  readonly #edgeTypeField: number;
  readonly #edgeNameField: number;
  readonly #edgeToField: number;
  readonly #nodeTypes: string[];
  readonly #edgeTypes: string[];
  /** The first edge field offset of each node, and the end offset at `nodeCount`. */
  readonly #firstEdge: Uint32Array;
  /**
   * The key node and table node of each ephemeron edge, by edge field offset.
   * V8 keeps a WeakMap value alive only while both are reachable.
   */
  readonly #ephemerons: Map<number, readonly [key: number, table: number]>;
  readonly #nativeType: number;
  #reachableFromRoot: Uint8Array | null = null;

  constructor(data: HeapSnapshotData) {
    const { meta } = data.snapshot;
    this.#nodes = data.nodes;
    this.#edges = data.edges;
    this.#strings = data.strings;
    this.#nodeFields = meta.node_fields.length;
    this.#edgeFields = meta.edge_fields.length;
    this.#typeField = meta.node_fields.indexOf('type');
    this.#nameField = meta.node_fields.indexOf('name');
    this.#selfSizeField = meta.node_fields.indexOf('self_size');
    const edgeCountField = meta.node_fields.indexOf('edge_count');
    const idField = meta.node_fields.indexOf('id');
    this.#edgeTypeField = meta.edge_fields.indexOf('type');
    this.#edgeNameField = meta.edge_fields.indexOf('name_or_index');
    this.#edgeToField = meta.edge_fields.indexOf('to_node');
    this.#nodeTypes = meta.node_types[0];
    this.#edgeTypes = meta.edge_types[0];
    this.#nativeType = this.#nodeTypes.indexOf('native');
    this.nodeCount = data.nodes.length / this.#nodeFields;
    this.#firstEdge = new Uint32Array(this.nodeCount + 1);
    let offset = 0;
    for (let node = 0; node < this.nodeCount; node++) {
      this.#firstEdge[node] = offset;
      offset += data.nodes[node * this.#nodeFields + edgeCountField]! * this.#edgeFields;
    }
    this.#firstEdge[this.nodeCount] = offset;
    const internal = this.#edgeTypes.indexOf('internal');
    const found: { edge: number; key: number; table: number }[] = [];
    const ids = new Set<number>();
    for (let edge = 0; edge < data.edges.length; edge += this.#edgeFields) {
      if (data.edges[edge + this.#edgeTypeField] !== internal) {
        continue;
      }
      const name = data.strings[data.edges[edge + this.#edgeNameField]!]!;
      if (!name.includes('part of key')) {
        continue;
      }
      const match = EPHEMERON.exec(name);
      if (match !== null) {
        const key = Number(match[1]);
        const table = Number(match[3]);
        found.push({ edge, key, table });
        ids.add(key).add(table);
      }
    }
    const byId = new Map<number, number>();
    for (let node = 0; node < this.nodeCount && byId.size < ids.size; node++) {
      const id = data.nodes[node * this.#nodeFields + idField]!;
      if (ids.has(id)) {
        byId.set(id, node);
      }
    }
    this.#ephemerons = new Map();
    for (const { edge, key, table } of found) {
      const keyNode = byId.get(key);
      const tableNode = byId.get(table);
      if (keyNode !== undefined && tableNode !== undefined) {
        this.#ephemerons.set(edge, [keyNode, tableNode]);
      }
    }
  }

  /** The node's type, such as `object`, `closure`, `string`, or `hidden`. */
  type(node: number): string {
    return this.#nodeTypes[this.#nodes[node * this.#nodeFields + this.#typeField]!]!;
  }

  /** The node's name: the constructor name of an object, the function name of a closure. */
  name(node: number): string {
    return this.#strings[this.#nodes[node * this.#nodeFields + this.#nameField]!]!;
  }

  selfSize(node: number): number {
    return this.#nodes[node * this.#nodeFields + this.#selfSizeField]!;
  }

  /** The edge field offsets of the node's outgoing edges. */
  *edges(node: number): Generator<number> {
    for (
      let edge = this.#firstEdge[node]!;
      edge < this.#firstEdge[node + 1]!;
      edge += this.#edgeFields
    ) {
      yield edge;
    }
  }

  edgeType(edge: number): string {
    return this.#edgeTypes[this.#edges[edge + this.#edgeTypeField]!]!;
  }

  /** The property or variable name of the edge, or its index for elements and hidden edges. */
  edgeName(edge: number): string {
    const value = this.#edges[edge + this.#edgeNameField]!;
    const type = this.edgeType(edge);
    return type === 'element' || type === 'hidden' ? String(value) : this.#strings[value]!;
  }

  edgeTarget(edge: number): number {
    return this.#edges[edge + this.#edgeToField]! / this.#nodeFields;
  }

  /** Marks the nodes of objects whose constructor name is in `names`. */
  objectsNamed(names: ReadonlySet<string>): { nodes: Uint8Array; count: number } {
    const nodes = new Uint8Array(this.nodeCount);
    let count = 0;
    for (let node = 0; node < this.nodeCount; node++) {
      if (names.has(this.name(node)) && this.type(node) === 'object') {
        nodes[node] = 1;
        count++;
      }
    }
    return { nodes, count };
  }

  /**
   * Marks the values of the module and closure variables named in `names`:
   * the nodes a context holds under one of the names.
   */
  variablesNamed(names: ReadonlySet<string>): { nodes: Uint8Array; count: number } {
    const nodes = new Uint8Array(this.nodeCount);
    let count = 0;
    const context = this.#edgeTypes.indexOf('context');
    for (let edge = 0; edge < this.#edges.length; edge += this.#edgeFields) {
      if (
        this.#edges[edge + this.#edgeTypeField] === context &&
        names.has(this.#strings[this.#edges[edge + this.#edgeNameField]!]!)
      ) {
        const target = this.#edges[edge + this.#edgeToField]! / this.#nodeFields;
        if (nodes[target] === 0) {
          nodes[target] = 1;
          count++;
        }
      }
    }
    return { nodes, count };
  }

  /**
   * Marks the nodes reachable from the root over strong edges without
   * entering a node in `blocked` or following an edge `skip` accepts. An
   * ephemeron value is reachable once its key and its table both are.
   */
  reachable(
    blocked: Uint8Array | null,
    skip?: (from: number, edge: number) => boolean,
  ): Uint8Array {
    const seen = new Uint8Array(this.nodeCount);
    const queue = new Uint32Array(this.nodeCount);
    let head = 0;
    let tail = 0;
    /** Ephemeron values waiting for their key or table, by the node they wait for. */
    const waiting = new Map<number, (readonly [key: number, table: number, value: number])[]>();
    const wait = (node: number, entry: readonly [number, number, number]) => {
      const list = waiting.get(node);
      if (list === undefined) {
        waiting.set(node, [entry]);
      } else {
        list.push(entry);
      }
    };
    const visit = (node: number): void => {
      if (seen[node] === 1 || blocked?.[node] === 1) {
        return;
      }
      seen[node] = 1;
      queue[tail++] = node;
      const pending = waiting.get(node);
      if (pending !== undefined) {
        waiting.delete(node);
        for (const entry of pending) {
          const [key, table, value] = entry;
          if (seen[key] === 1 && seen[table] === 1) {
            visit(value);
          } else {
            wait(seen[key] === 1 ? table : key, entry);
          }
        }
      }
    };
    const weak = this.#edgeTypes.indexOf('weak');
    visit(0);
    while (head < tail) {
      const node = queue[head++]!;
      for (
        let edge = this.#firstEdge[node]!;
        edge < this.#firstEdge[node + 1]!;
        edge += this.#edgeFields
      ) {
        if (this.#edges[edge + this.#edgeTypeField] === weak || skip?.(node, edge) === true) {
          continue;
        }
        const target = this.#edges[edge + this.#edgeToField]! / this.#nodeFields;
        const ephemeron = this.#ephemerons.get(edge);
        if (ephemeron === undefined) {
          visit(target);
          continue;
        }
        const [key, table] = ephemeron;
        if (seen[key] === 1 && seen[table] === 1) {
          visit(target);
        } else {
          wait(seen[key] === 1 ? table : key, [key, table, target]);
        }
      }
    }
    return seen;
  }

  /** The nodes reachable from the root with nothing blocked. */
  get reachableFromRoot(): Uint8Array {
    return (this.#reachableFromRoot ??= this.reachable(null));
  }

  /** Whether the node is the backing store of an `ArrayBuffer`, which V8 allocates outside the heap. */
  isBufferData(node: number): boolean {
    return (
      this.#nodes[node * this.#nodeFields + this.#typeField] === this.#nativeType &&
      this.name(node) === 'system / JSArrayBufferData'
    );
  }

  /** The summed self size of the nodes in `nodes`. */
  bytes(nodes: Uint8Array): HeapBytes {
    const bytes = { heap: 0, buffers: 0 };
    for (let node = 0; node < this.nodeCount; node++) {
      if (nodes[node] === 1) {
        bytes[this.isBufferData(node) ? 'buffers' : 'heap'] += this.selfSize(node);
      }
    }
    return bytes;
  }

  /** The self size of the nodes reachable from the root that are not in `reachable`. */
  bytesLost(reachable: Uint8Array): HeapBytes {
    const all = this.reachableFromRoot;
    const bytes = { heap: 0, buffers: 0 };
    for (let node = 0; node < this.nodeCount; node++) {
      if (all[node] === 1 && reachable[node] === 0) {
        bytes[this.isBufferData(node) ? 'buffers' : 'heap'] += this.selfSize(node);
      }
    }
    return bytes;
  }

  /** A class or type label of the node for summaries: the constructor name of an object, `(string)` for strings. */
  label(node: number): string {
    const type = this.type(node);
    if (type === 'object' || type === 'native') {
      return this.name(node);
    }
    return `(${type})`;
  }
}

/** Self sizes split into heap objects and `ArrayBuffer` backing stores. */
export interface HeapBytes {
  heap: number;
  buffers: number;
}
