/* eslint-disable no-console -- Benchmark output is the machine-readable result. */
import { withChecksLock } from '@noemata/dev-cli/checks/checks_lock.mts';

/**
 * Runs every transport variant at 1, 4 and 16 tasks in flight, each in a fresh
 * process under the checks lock, and prints the median and range of each
 * figure across rounds. `node run.mjs [rounds] [tasks] [variants...]`.
 */
const [roundsText = '3', countText = '50000', ...selected] = process.argv.slice(2);
const variants =
  selected.length > 0 ? selected : ['native', 'post', 'ring', 'ring-batch', 'ring-spin'];
const inflights = [1, 4, 16];
const rounds = Number(roundsText);
const measure = new URL('./measure.mjs', import.meta.url).pathname;

/** @type {Map<string, Record<string, number>[]>} */
const results = new Map();
for (let round = 0; round < rounds; round++) {
  // Alternate the order so drift on a shared machine does not favour one variant.
  const order = round % 2 === 0 ? variants : [...variants].reverse();
  for (const variant of order) {
    for (const inflight of inflights) {
      const line = await withChecksLock(`worker transport ${variant}/${inflight}`, (lease) => {
        const child = lease.spawn('node', [measure, variant, String(inflight), countText], {
          stdio: 'pipe',
        });
        let output = '';
        child.stdout.on('data', (chunk) => (output += chunk));
        child.stderr.on('data', (chunk) => process.stderr.write(chunk));
        return new Promise((resolve, reject) =>
          child.once('exit', (code) =>
            code === 0 ? resolve(output.trim()) : reject(new Error(`${variant} exited ${code}`)),
          ),
        );
      });
      const key = `${variant}\t${inflight}`;
      results.set(key, [...(results.get(key) ?? []), JSON.parse(String(line))]);
    }
  }
}

const fields = [
  'main_cpu_us',
  'main_system_us',
  'worker_cpu_us',
  'process_cpu_us',
  'wall_us',
  'latency_p50_us',
  'latency_p99_us',
];
console.log(['variant', 'in_flight', ...fields].join('\t'));
for (const [key, samples] of results) {
  const cells = fields.map((field) => {
    const values = samples.map((sample) => sample[field]).sort((a, b) => a - b);
    const median = values[Math.floor(values.length / 2)];
    return `${median} (${values[0]}–${values.at(-1)})`;
  });
  console.log([key, ...cells].join('\t'));
}
