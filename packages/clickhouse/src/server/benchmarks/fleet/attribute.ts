import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import {
  attributeHeap,
  breakDownClass,
  bytesByOwner,
  internedFirst,
  OWNER_GROUPS,
  PLANNED_OWNERS,
  type Attribution,
  type ClassBreakdown,
} from './heap_attribution.ts';
import { HeapGraph, readHeapSnapshot, type HeapBytes } from './heap_snapshot.ts';
import { markdownTable } from './result.ts';

/**
 * Attributes the heap snapshots that `worker.ts` writes with
 * `FLEET_HEAP_SNAPSHOT` to the owner groups of workflow engine state and to
 * the planned owners they belong to.
 *
 * ```sh
 * node --max-old-space-size=8192 packages/clickhouse/src/server/benchmarks/fleet/attribute.ts \
 *   200:test-output/fleet-evaluate/200.heapsnapshot 1000:test-output/fleet-evaluate/1000.heapsnapshot \
 *   [--class=QueryTemplate]
 * ```
 *
 * Each positional argument is `<workflows>:<snapshot>`. `--class` adds the
 * holders and fields of a class, and may repeat.
 */
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { class: { type: 'string', multiple: true, default: [] } },
});
const snapshots = positionals.map((argument) => {
  const separator = argument.indexOf(':');
  const workflows = Number(argument.slice(0, separator));
  assert(
    separator > 0 && Number.isInteger(workflows) && workflows > 0,
    `Expected <workflows>:<snapshot>, got ${argument}`,
  );
  return { workflows, path: argument.slice(separator + 1) };
});
assert(snapshots.length > 0, 'Usage: attribute.ts <workflows>:<snapshot>… [--class=<name>]…');

const MiB = 2 ** 20;
const kb = (bytes: number, workflows: number) => (bytes / workflows / 1000).toFixed(1);
const mib = (bytes: number) => (bytes / MiB).toFixed(1);

/**
 * One snapshot's attributions: `owned` in the order of `OWNER_GROUPS`, where
 * the interned nodes count in their own row, and `shared` with that row
 * first, where an interned node counts with the last owner that reaches it.
 */
interface Measured {
  workflows: number;
  owned: Attribution;
  shared: Attribution;
}

/** One snapshot's attribution, per workflow and in total. */
function formatAttribution(workflows: number, attribution: Attribution): string {
  const rows = attribution.rows.map((row) => [
    row.label,
    row.owner,
    String(row.objects),
    (row.objects / workflows).toFixed(1),
    kb(row.exclusive.heap, workflows),
    kb(row.partition.heap, workflows),
    kb(row.partition.buffers, workflows),
    mib(row.partition.heap),
  ]);
  const total = (label: string, owner: string, bytes: HeapBytes) => [
    label,
    owner,
    '',
    '',
    '',
    kb(bytes.heap, workflows),
    kb(bytes.buffers, workflows),
    mib(bytes.heap),
  ];
  rows.push(
    total('other', PLANNED_OWNERS.rest, attribution.other),
    total('reachable', '', attribution.reachable),
  );
  return markdownTable(
    [
      'row',
      'planned owner',
      'objects',
      'objects/wf',
      'exclusive heap KB/wf',
      'heap KB/wf',
      'buffers KB/wf',
      'heap MiB',
    ],
    rows,
  );
}

/** The heap bytes of each planned owner in one snapshot, in both attributions. */
function formatOwners({ workflows, owned, shared }: Measured): string {
  const sharedBytes = new Map(bytesByOwner(shared));
  return markdownTable(
    [
      'planned owner',
      'heap KB/wf',
      'heap MiB',
      'with its interned nodes: heap KB/wf',
      'with its interned nodes: heap MiB',
    ],
    [
      ...bytesByOwner(owned).map(([owner, bytes]) => {
        const withInterned = sharedBytes.get(owner)!;
        return [
          owner,
          kb(bytes.heap, workflows),
          mib(bytes.heap),
          kb(withInterned.heap, workflows),
          mib(withInterned.heap),
        ];
      }),
      [
        'reachable',
        kb(owned.reachable.heap, workflows),
        mib(owned.reachable.heap),
        kb(shared.reachable.heap, workflows),
        mib(shared.reachable.heap),
      ],
    ],
  );
}

/** The slope in bytes per workflow and the intercept in bytes of the least-squares line through `points`. */
function line(points: readonly (readonly [workflows: number, bytes: number])[]): {
  slope: number;
  fixed: number;
} {
  const mean = (pick: (point: readonly [number, number]) => number) =>
    points.reduce((sum, point) => sum + pick(point), 0) / points.length;
  const x = mean(([workflows]) => workflows);
  const y = mean(([, bytes]) => bytes);
  const slope =
    points.reduce((sum, [workflows, bytes]) => sum + (workflows - x) * (bytes - y), 0) /
    points.reduce((sum, [workflows]) => sum + (workflows - x) ** 2, 0);
  return { slope, fixed: y - slope * x };
}

/**
 * The per-workflow change of each planned owner's heap bytes between
 * consecutive counts, and the line through every count with its fixed part,
 * for both attributions.
 */
function formatOwnerSlopes(sorted: readonly Measured[]): string {
  const pairs = sorted.slice(1).map((result, index) => [sorted[index]!, result] as const);
  const columns = (pick: (result: Measured) => Attribution, owner: string): string[] => {
    const bytes = (result: Measured) =>
      owner === 'reachable'
        ? pick(result).reachable.heap
        : bytesByOwner(pick(result)).find(([name]) => name === owner)![1].heap;
    const { slope, fixed } = line(sorted.map((result) => [result.workflows, bytes(result)]));
    return [
      ...pairs.map(([from, to]) => kb(bytes(to) - bytes(from), to.workflows - from.workflows)),
      (slope / 1000).toFixed(2),
      mib(fixed),
    ];
  };
  const header = (prefix: string) => [
    ...pairs.map(([from, to]) => `${prefix}${from.workflows} → ${to.workflows} KB/wf`),
    `${prefix}line KB/wf`,
    `${prefix}fixed MiB`,
  ];
  return markdownTable(
    ['planned owner', ...header(''), ...header('with its interned nodes: ')],
    [...Object.values(PLANNED_OWNERS), 'reachable'].map((owner) => [
      owner,
      ...columns((result) => result.owned, owner),
      ...columns((result) => result.shared, owner),
    ]),
  );
}

/** The per-workflow change of each partition row's heap bytes between consecutive counts. */
function formatSlopes(sorted: readonly Measured[]): string {
  const pairs = sorted.slice(1).map((result, index) => [sorted[index]!, result] as const);
  const value = (attribution: Attribution, label: string): HeapBytes =>
    label === 'other'
      ? attribution.other
      : label === 'reachable'
        ? attribution.reachable
        : attribution.rows.find((row) => row.label === label)!.partition;
  const per = (from: Measured, to: Measured, pick: (attribution: Attribution) => number) =>
    kb(pick(to.owned) - pick(from.owned), to.workflows - from.workflows);
  const header = pairs.flatMap(([from, to]) => [
    `${from.workflows} → ${to.workflows} heap KB/wf`,
    'buffers KB/wf',
  ]);
  const owners = markdownTable(
    ['row', ...header],
    [...OWNER_GROUPS.map((group) => group.label), 'other', 'reachable'].map((label) => [
      label,
      ...pairs.flatMap(([from, to]) => [
        per(from, to, (attribution) => value(attribution, label).heap),
        per(from, to, (attribution) => value(attribution, label).buffers),
      ]),
    ]),
  );
  // The labels of `other` whose bytes grow most between the smallest and the largest count.
  const first = sorted[0]!;
  const last = sorted.at(-1)!;
  const growth = [...last.owned.otherByLabel]
    .map(([label, bytes]): [string, number] => [
      label,
      bytes - (first.owned.otherByLabel.get(label) ?? 0),
    ])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15);
  const other = markdownTable(
    ['other by class', `${first.workflows} → ${last.workflows} KB/wf`],
    growth.map(([label, bytes]) => [label, kb(bytes, last.workflows - first.workflows)]),
  );
  return `${owners}\n\n${other}`;
}

/** Node and document classes whose instances count in `other` with at least this many bytes are listed. */
const LISTED_OTHER_BYTES = 1000;

/**
 * The classes named `…Node` or `…Document` whose instances no row removes. A
 * tier class in this list has no row; a query node class is held by an object
 * outside the rows.
 */
function formatUnowned({ workflows, owned }: Measured): string {
  const rows = [...owned.otherByLabel]
    .filter(([label, bytes]) => /(Node|Document)$/.test(label) && bytes >= LISTED_OTHER_BYTES)
    .sort((a, b) => b[1] - a[1]);
  return markdownTable(
    ['node or document class in other', 'KB', 'KB/wf'],
    rows.map(([label, bytes]) => [label, (bytes / 1000).toFixed(1), kb(bytes, workflows)]),
  );
}

function formatBreakdown(workflows: number, breakdown: ClassBreakdown): string {
  const holders = breakdown.holders
    .slice(0, 25)
    .map(([holder, count]) => `${String(count).padStart(8)}  ${holder}`)
    .join('\n');
  const fields = breakdown.fields
    .map(
      ([field, bytes]) =>
        `${kb(bytes.heap, workflows).padStart(8)} heap KB/wf ${kb(bytes.buffers, workflows).padStart(8)} buffers KB/wf  ${field}`,
    )
    .join('\n');
  return [
    `${breakdown.className}: ${breakdown.objects} objects (${(breakdown.objects / workflows).toFixed(1)}/wf), exclusive ${kb(breakdown.exclusive.heap, workflows)} heap KB/wf`,
    'Holders:',
    holders,
    'Fields (bytes only that field reaches):',
    fields,
  ].join('\n');
}

const results: Measured[] = [];
for (const { workflows, path } of snapshots) {
  const startedAt = performance.now();
  const graph = new HeapGraph(await readHeapSnapshot(path));
  const result: Measured = {
    workflows,
    owned: attributeHeap(graph, OWNER_GROUPS),
    shared: attributeHeap(graph, internedFirst(OWNER_GROUPS)),
  };
  results.push(result);
  process.stdout.write(
    [
      `## ${workflows} workflows (${path}, ${((performance.now() - startedAt) / 1000).toFixed(0)} s)`,
      formatAttribution(workflows, result.owned),
      '### Interned query nodes first: an interned node counts with the last owner that reaches it',
      formatAttribution(workflows, result.shared),
      '### By planned owner',
      formatOwners(result),
      '',
    ].join('\n\n'),
  );
  for (const className of values.class) {
    process.stdout.write(`${formatBreakdown(workflows, breakDownClass(graph, className))}\n\n`);
  }
}
const sorted = [...results].sort((a, b) => a.workflows - b.workflows);
process.stdout.write(
  `## Node and document classes that no row removes, ${sorted.at(-1)!.workflows} workflows\n\n${formatUnowned(sorted.at(-1)!)}\n\n`,
);
if (sorted.length > 1) {
  process.stdout.write(
    [
      '## Per-workflow slope by planned owner',
      formatOwnerSlopes(sorted),
      '## Per-workflow slope by row',
      formatSlopes(sorted),
      '',
    ].join('\n\n'),
  );
}
