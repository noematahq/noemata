import { expect, test } from 'vitest';
import type { Allocation } from './allocation.ts';
import {
  formatReport,
  slopes,
  type FleetMemory,
  type FleetResult,
  type ThreadSummary,
} from './result.ts';

const MiB = 2 ** 20;

function memory(heapMiB: number): FleetMemory {
  return {
    rss: 2 * heapMiB * MiB,
    heapTotal: heapMiB * MiB,
    heapUsed: heapMiB * MiB,
    external: 10 * MiB,
    arrayBuffers: heapMiB * 0.1 * MiB,
    keptRegions: heapMiB * 0.04 * MiB,
  };
}

/** An allocation with one major collection and `minorCount` minor collections of 1 ms each. */
function allocation(bytes: number, minorCount: number): Allocation {
  return {
    bytes,
    minor: { count: minorCount, ms: minorCount },
    major: { count: 1, ms: 20 },
    all: { count: minorCount + 1, ms: minorCount + 20 },
  };
}

/** A thread with `heapMiB` of used heap and `programs` kept programs, each with two codes. */
function thread(threadId: number, heapMiB: number, programs: number): ThreadSummary {
  return {
    threadId,
    heapUsed: heapMiB * MiB,
    external: MiB,
    arrayBuffers: heapMiB * 0.01 * MiB,
    programs: {
      programs,
      keptPrograms: programs,
      codes: programs * 2,
      compiledCodes: programs,
    },
  };
}

function result(workflows: number, heapMiB: number): FleetResult {
  return {
    action: 'measure',
    workflows,
    occurrences: 2,
    kinds: { threshold: workflows },
    files: 4,
    viewCompilations: 1,
    queries: workflows * 2,
    emittedRecords: 0,
    emittedMetrics: 0,
    loaded: memory(10),
    prepared: memory(50),
    preparationMs: 1000,
    ticks: [
      {
        wallMs: 100,
        mainThreadCpuMs: 80,
        processCpuMs: 100,
        collectMs: 10,
        allocation: allocation(workflows * 2_000_000, 40),
        runAllocatedBytes: workflows * 1_500_000,
        slices: workflows,
        memory: memory(heapMiB - 1),
        internedEntries: 1000,
        openStatements: 0,
      },
      {
        wallMs: 50,
        mainThreadCpuMs: workflows * 4,
        processCpuMs: workflows * 5,
        collectMs: 10,
        allocation: allocation(workflows * 1_000_000, workflows / 10),
        runAllocatedBytes: workflows * 800_000,
        slices: workflows,
        memory: memory(heapMiB),
        internedEntries: 1000,
        openStatements: 0,
      },
    ],
    final: memory(heapMiB),
    census: {
      counts: {
        QueryTemplate: workflows * 20,
        SharedInMemoryPlan: workflows,
        WorkflowDefinitionNode: workflows,
        WorkflowInstanceNode: workflows,
        DetectionStepNode: workflows,
        DetectionInstanceNode: workflows,
        AlertMachine: workflows,
        PreparedStatement: workflows * 6,
        KeptStatement: workflows * 2,
      },
      planBuffers: { count: workflows * 2, bytes: workflows * 94_000 },
    },
    censusMs: 100,
    sqlWorkers: 0,
    arenaMiB: 0,
    arena: null,
    heapSnapshot: null,
    threads: [thread(1, heapMiB, 0), thread(9, heapMiB / 4, workflows * 6)],
    statements: {
      prepared: {
        clickhouse: workflows,
        transition: workflows,
        record_emit: workflows,
        settled_emit: workflows * 2,
        other: workflows,
      },
      kept: {
        clickhouse: workflows / 2,
        transition: 10,
        record_emit: 20,
        settled_emit: workflows / 4,
        other: 5,
      },
      keptTotal: workflows / 2 + workflows / 4 + 35,
    },
    memoryDetail: null,
    mark: null,
    releases: [],
  };
}

test('slopes divide the change between consecutive counts by the added workflows', () => {
  expect(slopes([result(1000, 300), result(100, 75)])).toEqual([
    {
      from: 100,
      to: 1000,
      heapUsed: (225 * MiB) / 900,
      arrayBuffers: (22.5 * MiB) / 900,
      external: 0,
      rss: (450 * MiB) / 900,
      planBufferBytes: 94_000,
      keptRegions: (9 * MiB) / 900,
      workerHeapUsed: [(56.25 * MiB) / 900],
      workerArrayBuffers: (0.5625 * MiB) / 900,
      prepared: 6,
      kept: 0.75,
      programs: 6,
      codes: 12,
    },
  ]);
});

test('more than two counts add the slope between the smallest and the largest', () => {
  const rows = slopes([result(1000, 300), result(100, 75), result(400, 150)]);
  expect(rows.map(({ from, to }) => `${from} → ${to}`)).toEqual([
    '100 → 400',
    '400 → 1000',
    '100 → 1000',
  ]);
  expect(rows.at(-1)!.heapUsed).toBe((225 * MiB) / 900);
});

test('a worker thread that one count lacks has no slope', () => {
  const single = result(100, 75);
  single.threads = single.threads.slice(0, 1);
  expect(slopes([single, result(1000, 300)])[0]!.workerHeapUsed).toEqual([null]);
});

test('the report holds memory, occurrences, object counts, statements, threads, and slopes', () => {
  expect(formatReport([result(100, 75), result(1000, 300)])).toMatchInlineSnapshot(`
    "| workflows | heapUsed MiB | first-occurrence heapUsed MiB | arrayBuffers MiB | external MiB | RSS MiB | plan buffers MiB | kept regions MiB | steady CPU ms/workflow | steady process CPU ms/workflow | last-occurrence allocated KB/workflow | last-occurrence GC ms/workflow |
    | --------: | -----------: | ----------------------------: | ---------------: | -----------: | ------: | ---------------: | ---------------: | ---------------------: | -----------------------------: | ------------------------------------: | -----------------------------: |
    |       100 |         75.0 |                          74.0 |              7.5 |         10.0 |   150.0 |              9.0 |              3.0 |                   4.00 |                           5.00 |                                1000.0 |                          0.300 |
    |      1000 |        300.0 |                         299.0 |             30.0 |         10.0 |   600.0 |             89.6 |             12.0 |                   4.00 |                           5.00 |                                1000.0 |                          0.120 |

    | workflows | occurrence | allocated MiB | allocated KB/wf | in runs KB/wf | minor GCs | minor GC ms | major GCs | major GC ms | GC pause % of main-thread CPU |
    | --------: | ---------: | ------------: | --------------: | ------------: | --------: | ----------: | --------: | ----------: | ----------------------------: |
    |       100 |          1 |         190.7 |          2000.0 |        1500.0 |        40 |          40 |         1 |          20 |                          75.0 |
    |       100 |          2 |          95.4 |          1000.0 |         800.0 |        10 |          10 |         1 |          20 |                           7.5 |
    |      1000 |          1 |        1907.3 |          2000.0 |        1500.0 |        40 |          40 |         1 |          20 |                          75.0 |
    |      1000 |          2 |         953.7 |          1000.0 |         800.0 |       100 |         100 |         1 |          20 |                           3.0 |

    | workflows | QueryTemplate | SharedInMemoryPlan | WorkflowDefinitionNode | WorkflowInstanceNode | DetectionStepNode | DetectionInstanceNode | AlertMachine | PreparedStatement | KeptStatement |
    | --------: | ------------: | -----------------: | ---------------------: | -------------------: | ----------------: | --------------------: | -----------: | ----------------: | ------------: |
    |       100 |          2000 |                100 |                    100 |                  100 |               100 |                   100 |          100 |               600 |           200 |
    |      1000 |         20000 |               1000 |                   1000 |                 1000 |              1000 |                  1000 |         1000 |              6000 |          2000 |

    | workflows | prepared | kept | ClickHouse kept / prepared | transition kept / prepared | record emit kept / prepared | settled emit kept / prepared | other in-memory kept / prepared |
    | --------: | -------: | ---: | -------------------------: | -------------------------: | --------------------------: | ---------------------------: | ------------------------------: |
    |       100 |      600 |  110 |                   50 / 100 |                   10 / 100 |                    20 / 100 |                     25 / 200 |                         5 / 100 |
    |      1000 |     6000 |  785 |                 500 / 1000 |                  10 / 1000 |                   20 / 1000 |                   250 / 2000 |                        5 / 1000 |

    | workflows |   thread | heapUsed MiB | arrayBuffers MiB | external MiB | programs | kept programs | codes | compiled codes |
    | --------: | -------: | -----------: | ---------------: | -----------: | -------: | ------------: | ----: | -------------: |
    |       100 |     main |         75.0 |              0.8 |          1.0 |        0 |             0 |     0 |              0 |
    |       100 | worker 1 |         18.8 |              0.2 |          1.0 |      600 |           600 |  1200 |            600 |
    |      1000 |     main |        300.0 |              3.0 |          1.0 |        0 |             0 |     0 |              0 |
    |      1000 | worker 1 |         75.0 |              0.8 |          1.0 |     6000 |          6000 | 12000 |           6000 |

    |  workflows | heapUsed KB/wf | arrayBuffers KB/wf | external KB/wf | RSS KB/wf | plan buffers KB/wf | kept regions KB/wf | worker 1 heapUsed KB/wf | worker arrayBuffers KB/wf | prepared/wf | kept/wf | programs/wf | codes/wf |
    | ---------: | -------------: | -----------------: | -------------: | --------: | -----------------: | -----------------: | ----------------------: | ------------------------: | ----------: | ------: | ----------: | -------: |
    | 100 → 1000 |          262.1 |               26.2 |            0.0 |     524.3 |               94.0 |               10.5 |                    65.5 |                       0.7 |        6.00 |    0.75 |        6.00 |    12.00 |"
  `);
});

test('a report of one count without a class census holds the memory, occurrence, statement and thread tables', () => {
  const single = result(100, 75);
  single.census.counts = null;
  expect(formatReport([single]).split('\n\n')).toHaveLength(4);
});
