/* eslint-disable no-console -- Benchmark output is the machine-readable result. */
import { withChecksLock } from '@noemata/dev-cli/checks/checks_lock.mts';

/**
 * Runs `sql_arena_bench.mjs` with each variant (`packets`, `arena`) in a fresh
 * process under the checks lock, alternating the order per round, and prints
 * the median and range of each figure.
 *
 * `node sql_arena_run.mjs cpu <small|large> <fresh|reused> <in flight> [rounds] [tasks]`
 * `node sql_arena_run.mjs memory <tasks> <in flight> [rounds]`
 */
const [mode = 'cpu', ...rest] = process.argv.slice(2);
const variants = ['packets', 'arena'];
/** @type {(variant: string) => string[]} */
let benchArgs;
let rounds;
if (mode === 'cpu') {
  const [kase = 'small', inputs = 'fresh', inflight = '1', roundsText = '5', count] = rest;
  benchArgs = (variant) => [
    'cpu',
    variant,
    kase,
    inputs,
    inflight,
    ...(count === undefined ? [] : [count]),
  ];
  rounds = Number(roundsText);
} else if (mode === 'memory') {
  const [count = '20000', inflight = '4', roundsText = '3'] = rest;
  benchArgs = (variant) => ['memory', variant, count, inflight];
  rounds = Number(roundsText);
} else {
  throw new Error(`unknown mode ${mode}`);
}
const directory = new URL('.', import.meta.url).pathname;

/** @type {Map<string, Record<string, unknown>[]>} */
const results = new Map();
for (let round = 0; round < rounds; round++) {
  for (const variant of round % 2 === 0 ? variants : [...variants].reverse()) {
    const args = benchArgs(variant);
    const label = args.join(' ');
    const line = await withChecksLock(`sql arena ${label}`, (lease) => {
      const child = lease.spawn('node', ['sql_arena_bench.mjs', ...args], {
        stdio: 'pipe',
        cwd: directory,
      });
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => process.stderr.write(chunk));
      return new Promise((resolve, reject) =>
        child.once('exit', (code) =>
          code === 0 ? resolve(output.trim()) : reject(new Error(`${label} exited ${code}`)),
        ),
      );
    });
    console.error(line);
    results.set(variant, [...(results.get(variant) ?? []), JSON.parse(String(line))]);
  }
}

/** Numeric fields, including those nested one level, as `name` or `parent.name`. @param {Record<string, unknown>} sample */
function numbers(sample) {
  /** @type {Record<string, number>} */
  const flat = {};
  for (const [key, value] of Object.entries(sample)) {
    if (typeof value === 'number') {
      flat[key] = value;
    } else if (typeof value === 'object' && value !== null) {
      for (const [inner, number] of Object.entries(value)) {
        if (typeof number === 'number') {
          flat[`${key}.${inner}`] = number;
        }
      }
    }
  }
  return flat;
}

for (const [variant, samples] of results) {
  const flats = samples.map(numbers);
  const summary = Object.keys(flats[0] ?? {}).map((field) => {
    const values = flats.map((flat) => flat[field] ?? 0).sort((a, b) => a - b);
    const median = values[Math.floor(values.length / 2)];
    return values[0] === values.at(-1)
      ? `${field}=${median}`
      : `${field}=${median} (${values[0]}–${values.at(-1)})`;
  });
  console.log(`${variant}\t${summary.join('\t')}`);
}
