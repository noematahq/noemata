"""Write compact, reproducible results; retain raw captures outside Git."""
import json
import statistics
import sys
from pathlib import Path
from summarize import summarize


def compact_heap(heap):
    return {
        'total_shallow': heap['total_shallow'],
        'query_node_shapes': heap['query_node_shapes'],
        'token_stream_shapes': heap['token_stream_shapes'],
        'constructors': heap['constructors'][:14] + [row for row in heap['constructors'][14:] if row['name'] == 'QueryNodeBase'],
        'largest_dominators': [{key: row[key] for key in ['type', 'name', 'shallow', 'retained']} for row in heap['largest_dominators'][:14]],
        'query_caches': [{key: row[key] for key in ['name', 'shallow', 'retained', 'properties']} for row in heap['query_caches'] if row['name'] in ['QueryParser', 'CompileCache']]
    }


def report(root):
    runs = summarize(root)
    environment = json.loads((root / 'environment.json').read_text())
    for run in runs:
        assert run['image'] == environment['runtime_image'], run['label']
        assert run['memory_limit'] == environment['limits']['server_bytes'], run['label']
        assert run['cgroup_events']['oom_kill'] == 0, run['label']
    columns = ['peak_rss', 'final_rss', 'final_main_heap_used', 'final_main_heap_capacity',
               'cgroup_peak', 'cgroup_final', 'process_cpu_seconds', 'browser_peak_pss']
    groups = {}
    for mode in sorted({run['mode'] for run in runs}):
        members = [run for run in runs if run['mode'] == mode and len(run['outcomes']) <= 1]
        if not members:
            continue
        groups[mode] = {'samples': len(members), 'labels': [run['label'] for run in members]}
        for key in columns:
            values = [run[key] for run in members if key in run]
            if values:
                groups[mode][key] = {'median': statistics.median(values), 'min': min(values), 'max': max(values)}
    diagnostics = {}
    for name in ['diagnostic-idle', 'diagnostic-catalog', 'diagnostic-pages', 'diagnostic-workflow']:
        directory = root / name
        heap = json.loads((directory / 'heap.json').read_text())
        allocations = json.loads((directory / 'allocations.json').read_text())
        diagnostics[name] = {
            'heap': compact_heap(heap),
            'allocations': {
                'allocatedBytes': allocations['allocatedBytes'],
                'representativeStacks': dict(list(allocations['representativeStacks'].items())[:6]),
                'owners': dict(list(allocations['owners'].items())[:40]),
                'syntax_bytes': {path: sum(size for owner, size in allocations['owners'].items() if path in owner)
                                 for path in ['query_node', '/lexer.ts', '/parser.ts', '/ast_compose', '/print_ast.ts', '/render_query_node.ts']}
            },
            'workers': {path.name: compact_heap(json.loads(path.read_text())) for path in sorted(directory.glob('retained-worker-*.summary.json'))}
        }
    return {'units': 'bytes unless named seconds, ms or kib; PSS and RSS are separate quantities',
            'environment': environment,
            'groups': groups, 'runs': runs, 'diagnostics': diagnostics,
            'excluded': 'All probe-* and preflight-* captures; instrumentation initially wrote inside the watched workspace. Diagnostic RSS/CPU are excluded from normal results.'}


if __name__ == '__main__':
    Path(sys.argv[2]).write_text(json.dumps(report(Path(sys.argv[1])), indent=2) + '\n')
