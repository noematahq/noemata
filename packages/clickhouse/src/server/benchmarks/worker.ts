import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { CASES, OCCURRENCES } from './cases.ts';
import type { OwnerAccounting } from './fleet/owner_accounting.ts';
import { collectGarbage, measure, type Measurement, type MeasurementMode } from './measurement.ts';
import type { Recording } from './workload.ts';

const [action, directory, name, mode] = process.argv.slice(2);
assert(action === 'record' || action === 'measure');
assert(directory && name && CASES[name]);
assert(mode === 'time' || mode === 'allocations');
const files = JSON.parse(readFileSync(join(directory, 'packs.json'), 'utf8')) as Record<
  string,
  string
>;
const recording: Recording =
  action === 'record'
    ? { responses: new Map(), installed: new Map(), outcomes: [], requests: [] }
    : deserialize(readFileSync(join(directory, `${name}.bin`)));
/**
 * `BENCHMARK_OWNER_COUNTS` names a directory that receives
 * `<case>.owners.json`: the node cache entries, the lookups, the kept
 * compiles and the in-memory statement work of the case
 * (`OwnerAccountingReport` in `fleet/owner_accounting.ts`), with a phase for
 * the first workflow occurrence and one for the rest, and `<case>.engine.md`
 * with the in-memory statement counts of each phase per occurrence. The
 * recorder loads the query node modules before the `modules` row and slows
 * every phase, so take no timings with it.
 */
const ownerCountsDirectory = process.env.BENCHMARK_OWNER_COUNTS ?? null;
let ownerAccounting: OwnerAccounting | null = null;
if (ownerCountsDirectory !== null) {
  const [{ OwnerAccounting }, { enableNodeAccounting }] = await Promise.all([
    import('./fleet/owner_accounting.ts'),
    import('@noemata/sql/node_accounting.ts'),
  ]);
  ownerAccounting = new OwnerAccounting({ workflow: 0, file: 0, view: 0 });
  enableNodeAccounting(ownerAccounting);
}
const rows: Measurement[] = [];
await collectGarbage();
const { runWorkload } = await measure(
  'modules',
  mode as MeasurementMode,
  rows,
  () => import('./workload.ts'),
);
const result = await runWorkload(
  CASES[name],
  files,
  recording,
  action === 'record',
  mode,
  rows,
  ownerAccounting === null
    ? null
    : (index) => {
        if (index === 0) {
          ownerAccounting?.phase('occurrence 1');
        }
      },
);
if (ownerAccounting !== null && ownerCountsDirectory !== null) {
  // A workflow case ended the phase of its first occurrence already.
  const following = 'workflow' in CASES[name];
  ownerAccounting.phase(following ? 'following occurrences' : name);
  const report = ownerAccounting.owners();
  writeFileSync(join(ownerCountsDirectory, `${name}.owners.json`), `${JSON.stringify(report)}\n`);
  const { formatEngineCounts } = await import('./engine_report.ts');
  writeFileSync(
    join(ownerCountsDirectory, `${name}.engine.md`),
    `${formatEngineCounts(
      report.phases.map((phase) => ({
        label:
          phase.name === 'following occurrences' ? `${phase.name}, per occurrence` : phase.name,
        counts: phase.engine,
        per: phase.name === 'following occurrences' ? OCCURRENCES - 1 : 1,
      })),
    )}\n`,
  );
}
if (action === 'record') {
  writeFileSync(join(directory, `${name}.bin`), serialize(recording));
}
process.stdout.write(`${JSON.stringify({ name, mode, rows, ...result })}\n`);
