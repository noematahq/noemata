import json
import tempfile
import unittest
from pathlib import Path
from summarize import summarize


class SummarizeTest(unittest.TestCase):
    def test_peak_units_phase_boundary_and_process_wide_rss(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = {'mode': 'idle', 'label': 'idle-0', 'profile': '', 'started': 1000,
                   'finished': 5000, 'phases': [{'name': 'idle-after', 'time': 3000}]}
            ignored = [{**run, 'label': 'diagnostic', 'profile': 'profile'},
                       {**run, 'label': 'preflight-idle'}]
            (root / 'completed.jsonl').write_text('\n'.join(json.dumps(r) for r in [run, *ignored]))
            (root / 'otlp.jsonl').write_text('')
            case = root / 'idle-0'
            case.mkdir()
            for name, value in [('container.json', [{'Image': 'fixture', 'HostConfig': {'Memory': 1024}}]),
                                ('fixture.json', {}), ('outcomes.json', [])]:
                (case / name).write_text(json.dumps(value))
            row = {'time': 2000, 'kind': 'main',
                   'memory': {'rss': 120, 'heapUsed': 20, 'heapTotal': 40},
                   'usage': {'maxRSS': 100}, 'processCPU': {'user': 500000, 'system': 250000},
                   'smaps': '0000-ffff ---p 00000000 00:00 0 [rollup]\nRss: 120 kB\nAnonymous: 40 kB',
                   'cgroup': {'memory.current': '90', 'memory.peak': '130',
                              'memory.stat': 'anon 40\nfile 20', 'memory.events': 'oom_kill 0'}}
            last = {**row, 'time': 2500, 'memory': {**row['memory'], 'rss': 90}}
            after = {**row, 'time': 4000, 'usage': {'maxRSS': 999}}
            (case / 'thread-0.jsonl').write_text('\n'.join(json.dumps(r) for r in [row, last, after]))
            (case / 'thread-1.jsonl').write_text(json.dumps({**row, 'kind': 'sql'}))
            result, = summarize(root)
            self.assertEqual({key: result[key] for key in ['peak_rss', 'final_rss', 'idle_rss_median',
                                                          'process_cpu_seconds', 'final_smaps_kib']},
                             {'peak_rss': 102400, 'final_rss': 90, 'idle_rss_median': 105,
                              'process_cpu_seconds': 0.75, 'final_smaps_kib': {'Rss': 120, 'Anonymous': 40}})
            self.assertEqual(set(result['threads']), {'main', 'sql'})


if __name__ == '__main__':
    unittest.main()
