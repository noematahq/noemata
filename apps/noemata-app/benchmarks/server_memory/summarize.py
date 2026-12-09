"""Summarize completed, unprofiled server controls without summing per-thread RSS."""
import json
import statistics
import sys
from pathlib import Path


def lines(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def counters(text):
    return {key.rstrip(':'): int(value) for key, value, *_ in (line.split() for line in text.splitlines()) if value.isdigit()}


def attributes(items):
    return {item['key']: next(iter(item['value'].values())) for item in items}


def summarize(root):
    telemetry = []
    for request in lines(root / 'otlp.jsonl'):
        if not request['url'].endswith('/metrics'):
            continue
        body = json.loads(request['body'])
        for resource in body.get('resourceMetrics', []):
            for scope in resource.get('scopeMetrics', []):
                for metric in scope.get('metrics', []):
                    if metric['name'] in ['noemata.thread.heap.used', 'nodejs.eventloop.delay.p99']:
                        for point in metric.get('gauge', {}).get('dataPoints', []):
                            telemetry.append({'metric': metric['name'], 'time': int(point['timeUnixNano']) / 1e6,
                                              'attributes': attributes(point.get('attributes', [])),
                                              'bytes': point.get('asDouble', point.get('asInt'))})
    results = []
    for run in lines(root / 'completed.jsonl'):
        if run['profile'] or run['label'].startswith(('probe-', 'preflight-')):
            continue
        directory = root / run['label']
        phases = {phase['name']: phase['time'] for phase in run['phases']}
        rows = [row for row in lines(directory / 'thread-0.jsonl') if row['time'] <= phases['idle-after']]
        tail = [row for row in rows if row['time'] >= phases['idle-after'] - 10000]
        last = rows[-1]
        container = json.loads((directory / 'container.json').read_text())[0]
        outcomes = json.loads((directory / 'outcomes.json').read_text())
        assert all(row['run.outcome'] == 'completed' for row in outcomes)
        result = {**run, 'image': container['Image'], 'memory_limit': container['HostConfig']['Memory'],
                  'fixture': json.loads((directory / 'fixture.json').read_text()),
                  'outcomes': outcomes, 'elapsed_seconds': (phases['idle-after'] - run['started']) / 1000,
                  'peak_rss': max(row['usage']['maxRSS'] for row in rows) * 1024,
                  'final_rss': last['memory']['rss'],
                  'idle_rss_median': statistics.median(row['memory']['rss'] for row in tail),
                  'final_main_heap_used': last['memory']['heapUsed'],
                  'final_main_heap_capacity': last['memory']['heapTotal'],
                  'process_cpu_seconds': sum(last['processCPU'].values()) / 1e6,
                  'final_smaps_kib': counters(last['smaps']),
                  'cgroup_peak': max(int(row['cgroup']['memory.peak']) for row in rows),
                  'cgroup_final': int(last['cgroup']['memory.current']),
                  'cgroup_stat': counters(last['cgroup']['memory.stat']),
                  'cgroup_events': counters(last['cgroup']['memory.events']),
                  'threads': [lines(path)[0]['kind'] for path in directory.glob('thread-*.jsonl')],
                  'thread_heap_observations': [point for point in telemetry if point['metric'] == 'noemata.thread.heap.used' and run['started'] <= point['time'] <= phases['idle-after']],
                  'event_loop_p99_observations': [{'time': point['time'], 'seconds': point['bytes']} for point in telemetry if point['metric'] == 'nodejs.eventloop.delay.p99' and run['started'] <= point['time'] <= phases['idle-after']]}
        if len(outcomes) > 1:
            result['occurrence_memory'] = []
            for outcome in outcomes:
                sample = min(rows, key=lambda row: abs(row['time'] - outcome['time']))
                result['occurrence_memory'].append({'occurrence': outcome['noemata.workflow.occurrence'],
                                                    'elapsed_seconds': (sample['time'] - run['started']) / 1000,
                                                    'run_duration_ms': outcome['run.duration_ms'],
                                                    'rss': sample['memory']['rss'],
                                                    'main_heap_used': sample['memory']['heapUsed'],
                                                    'cgroup_current': int(sample['cgroup']['memory.current'])})
            bins = {}
            for row in rows:
                bucket = int((row['time'] - run['started']) / 10000) * 10
                bins[bucket] = max(bins.get(bucket, 0), row['memory']['rss'])
            result['rss_10_second_maxima'] = list(bins.items())
        if (directory / 'browser.jsonl').exists():
            result['browser'] = []
            for browser in lines(directory / 'browser.jsonl'):
                metrics = {item['name']: item['value'] for item in browser['metrics']['metrics']}
                relevant = [row for row in rows if browser.get('started', browser['completed'] - 1000) <= row['time'] <= browser['completed'] + 1000]
                result['browser'].append({'route': browser.get('route', 'about:blank'),
                                          'render_ms': browser['completed'] - browser.get('started', browser['completed']),
                                          'pss': sum(p['pss'] for p in browser['memory']),
                                          'main_heap_used': metrics.get('JSHeapUsedSize'),
                                          'main_heap_capacity': metrics.get('JSHeapTotalSize'),
                                          'worker_heaps': browser.get('workerHeaps', []),
                                          'server_rss': max(row['memory']['rss'] for row in relevant),
                                          'requests': len(browser.get('requests', []))})
            result['browser_peak_pss'] = max(sum(p['pss'] for p in sample['processes']) for sample in json.loads((directory / 'browser-samples.json').read_text()))
        results.append(result)
    return results


if __name__ == '__main__':
    Path(sys.argv[2]).write_text(json.dumps(summarize(Path(sys.argv[1])), indent=2) + '\n')
