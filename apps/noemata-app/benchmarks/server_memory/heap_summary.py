"""Summarize V8 heap snapshots, excluding weak edges from dominator analysis."""
import json
import sys
from array import array
from collections import Counter, defaultdict


def dominators(successors, predecessors, root=0):
    """Lengauer–Tarjan immediate dominators; unreachable vertices have no dominator."""
    count = len(successors)
    number = array('I', [0]) * count
    vertex = [root]
    parent = [0]
    number[root] = 1
    stack = [(root, iter(successors[root]))]
    while stack:
        source, edges = stack[-1]
        target = next(edges, None)
        if target is None:
            stack.pop()
        elif number[target] == 0:
            number[target] = len(vertex) + 1
            vertex.append(target)
            parent.append(number[source] - 1)
            stack.append((target, iter(successors[target])))
    size = len(vertex)
    semi = list(range(size))
    label = list(range(size))
    ancestor = [-1] * size
    immediate = [-1] * size
    buckets = [[] for _ in range(size)]

    def evaluate(node):
        if ancestor[node] == -1:
            return label[node]
        path = []
        cursor = node
        while ancestor[cursor] != -1 and ancestor[ancestor[cursor]] != -1:
            path.append(cursor)
            cursor = ancestor[cursor]
        for cursor in reversed(path):
            if semi[label[ancestor[cursor]]] < semi[label[cursor]]:
                label[cursor] = label[ancestor[cursor]]
            ancestor[cursor] = ancestor[ancestor[cursor]]
        return label[node]

    for current in range(size - 1, 0, -1):
        for pred in predecessors[vertex[current]]:
            if number[pred]:
                semi[current] = min(semi[current], semi[evaluate(number[pred] - 1)])
        buckets[semi[current]].append(current)
        ancestor[current] = parent[current]
        for candidate in buckets[parent[current]]:
            best = evaluate(candidate)
            immediate[candidate] = best if semi[best] < semi[candidate] else parent[current]
        buckets[parent[current]] = []
    for current in range(1, size):
        if immediate[current] != semi[current]:
            immediate[current] = immediate[immediate[current]]
    result = [-1] * count
    for current in range(1, size):
        result[vertex[current]] = vertex[immediate[current]]
    return result, vertex


def summarize(path):
    with open(path) as source:
        snapshot = json.load(source)
    meta = snapshot['snapshot']['meta']
    nf, ef = meta['node_fields'], meta['edge_fields']
    nw, ew = len(nf), len(ef)
    raw, edges, strings = snapshot['nodes'], snapshot['edges'], snapshot['strings']
    types, edge_types = meta['node_types'][0], meta['edge_types'][0]
    count = len(raw) // nw
    successors = [array('I') for _ in range(count)]
    predecessors = [array('I') for _ in range(count)]
    properties = [{} for _ in range(count)]
    shallow = array('Q', (raw[i + nf.index('self_size')] for i in range(0, len(raw), nw)))
    names = [strings[raw[i + nf.index('name')]] for i in range(0, len(raw), nw)]
    node_types = [types[raw[i + nf.index('type')]] for i in range(0, len(raw), nw)]
    offset = 0
    for source in range(count):
        for _ in range(raw[source * nw + nf.index('edge_count')]):
            kind = edge_types[edges[offset + ef.index('type')]]
            target = edges[offset + ef.index('to_node')] // nw
            if kind != 'weak':
                successors[source].append(target)
                predecessors[target].append(source)
            if kind == 'property':
                properties[source][strings[edges[offset + ef.index('name_or_index')]]] = target
            offset += ew
    immediate, order = dominators(successors, predecessors)
    retained = array('Q', shallow)
    for node in reversed(order[1:]):
        retained[immediate[node]] += retained[node]
    kinds = Counter()
    totals = defaultdict(lambda: [0, 0])
    query_nodes = []
    tokens = []
    for node, props in enumerate(properties):
        totals[(node_types[node], names[node] if node_types[node] == 'object' else '')][0] += 1
        totals[(node_types[node], names[node] if node_types[node] == 'object' else '')][1] += shallow[node]
        if 'kind' in props and 'body' in props and node_types[props['kind']] == 'string':
            kinds[names[props['kind']]] += 1
            query_nodes.append(node)
        if {'kinds', 'starts', 'ends'} <= props.keys():
            tokens.append(node)

    def describe(node):
        chain = []
        ancestor = immediate[node]
        while ancestor >= 0 and len(chain) < 8:
            chain.append({'type': node_types[ancestor], 'name': names[ancestor][:160], 'retained': retained[ancestor]})
            ancestor = immediate[ancestor]
        return {'index': node, 'type': node_types[node], 'name': names[node][:200], 'shallow': shallow[node], 'retained': retained[node], 'properties': list(properties[node])[:25], 'dominators': chain}

    # Sum disjoint dominator subtrees; summing every node's retained size double-counts children.
    def category(nodes):
        selected = set(nodes)
        roots = []
        for node in nodes:
            ancestor = immediate[node]
            while ancestor >= 0 and ancestor not in selected:
                ancestor = immediate[ancestor]
            if ancestor < 0:
                roots.append(node)
        return {'count': len(nodes), 'shallow': sum(shallow[n] for n in nodes), 'dominated_bytes': sum(retained[n] for n in roots)}

    return {
        'nodes': count, 'reachable': len(order), 'total_shallow': sum(shallow),
        'query_node_shapes': {**category(query_nodes), 'kinds': dict(kinds)},
        'token_stream_shapes': category(tokens),
        'constructors': [{'type': key[0], 'name': key[1], 'count': value[0], 'shallow': value[1]} for key, value in sorted(totals.items(), key=lambda item: -item[1][1])[:60]],
        'largest_dominators': [describe(n) for n in sorted(range(1, count), key=lambda n: -retained[n])[:40]],
        'query_caches': [describe(n) for n, name in enumerate(names) if name in ['QueryCache', 'QueryParser', 'CompileCache', 'LRUCache', 'FrameStore', 'SourceDocument', 'TokenStream'] and node_types[n] == 'object']
    }


if __name__ == '__main__':
    with open(sys.argv[2], 'w') as output:
        json.dump(summarize(sys.argv[1]), output, indent=2)
