import { expect, test } from 'vitest';
import { EngineAccounting } from '@noemata/sql/engine/engine_accounting.ts';
import type { OwnerPhase, StatementCounts } from './owner_accounting.ts';
import { formatOwnerCounts, type FleetOwnerCounts } from './owner_report.ts';

const NO_STATEMENTS: StatementCounts = {
  invocations: 0,
  instanceStatements: 0,
  replayed: 0,
  compiled: 0,
  inline: 0,
  newNodes: 0,
  kept: 0,
  keptOnNewNodes: 0,
  replacedInstance: 0,
  droppedSameInstance: 0,
};

/**
 * The counts of a fleet of `workflows` in which every workflow acquires 10
 * nodes in its first run and 2 in its second, and adds one node to a cache of
 * 800 module constants.
 */
function counts(workflows: number): FleetOwnerCounts {
  const cache = (inserted: number) => [
    {
      label: 'QueryBinaryNode',
      entries: 800 + inserted,
      preexisting: 800,
      inserted,
      evicted: 0,
    },
  ];
  const occurrence = (index: number): OwnerPhase => ({
    name: `occurrence ${index + 1}`,
    lookups: [
      { source: 'intern', outcome: 'hit', lookups: (index === 0 ? 9 : 2) * workflows },
      ...(index === 0
        ? [{ source: 'intern' as const, outcome: 'miss' as const, lookups: workflows }]
        : []),
    ],
    caches: cache(workflows),
    brackets: {
      kind: 'workflow',
      brackets: workflows,
      acquisitions: (index === 0 ? 10 : 2) * workflows,
      distinct: (index === 0 ? 6 : 1) * workflows,
      roots: (index === 0 ? 3 : 1) * workflows,
      probeHits: 4 * workflows,
      maxAcquisitions: index === 0 ? 12 : 2,
    },
    statements: {
      ...NO_STATEMENTS,
      invocations: 4 * workflows,
      instanceStatements: 3 * workflows,
      replayed: index === 0 ? 0 : 3 * workflows,
      compiled: index === 0 ? 4 * workflows : workflows,
      newNodes: index === 0 ? 4 * workflows : workflows,
      kept: index === 0 ? 3 * workflows : 0,
      keptOnNewNodes: index === 0 ? 3 * workflows : 0,
    },
    engine: new EngineAccounting().take(),
    sites: [
      {
        site: 'packages/frames/src/shared/db/view_compiler.ts:447',
        acquisitions: 2 * workflows,
      },
      ...(index === 0
        ? [
            {
              site: 'packages/frames/src/shared/workflows/detection/alert_query.ts:12',
              acquisitions: 8 * workflows,
            },
          ]
        : []),
    ],
  });
  return {
    workflows,
    hostFrames: 8,
    owners: { workflow: workflows, file: 32, view: 32 },
    phases: [
      {
        name: 'views',
        lookups: [],
        caches: cache(0),
        brackets: null,
        statements: NO_STATEMENTS,
        engine: new EngineAccounting().take(),
        sites: [],
      },
      occurrence(0),
      occurrence(1),
    ],
    classes: [
      {
        label: 'all classes',
        nodes: 800 + workflows,
        pairs: { workflow: 5 * workflows, file: 0, view: 0 },
        workflows: { none: 800, one: workflows - 10, few: 6, many: 3, all: 1 },
      },
    ],
    statementNodes: { all: 5 * workflows, invocations: 5 * workflows },
    invocationsByViewInstances: { one: 3 * workflows, more: 0 },
  };
}

test('the owner count tables report slopes per workflow and the bounds of the owner lists', () => {
  expect(formatOwnerCounts([counts(1000), counts(200)])).toMatchInlineSnapshot(`
    "## Node cache entries

    | workflows | entries before the runs | after occurrence 1 | after the last occurrence | module constants | evicted |        largest cache |
    | --------: | ----------------------: | -----------------: | ------------------------: | ---------------: | ------: | -------------------: |
    |       200 |                     800 |               1000 |                      1000 |              800 |       0 | QueryBinaryNode 1000 |
    |      1000 |                     800 |               1800 |                      1800 |              800 |       0 | QueryBinaryNode 1800 |

    ### Entries after the last occurrence by cache

    |           cache | 200 wf | 1000 wf | 200 → 1000 per wf | evicted |
    | --------------: | -----: | ------: | ----------------: | ------: |
    | QueryBinaryNode |   1000 |    1800 |               1.0 |       0 |
    |    other caches |      0 |       0 |               0.0 |       0 |
    |      all caches |   1000 |    1800 |               1.0 |       0 |

    ## Lookups by source and outcome

    ### 200 workflows

    |                  phase | intern hit | intern miss | intern bypass | text hit | text miss | syntax hit | syntax miss | probe hit | probe miss | probe bypass |
    | ---------------------: | ---------: | ----------: | ------------: | -------: | --------: | ---------: | ----------: | --------: | ---------: | -----------: |
    | before the runs, total |          0 |           0 |             0 |        0 |         0 |          0 |           0 |         0 |          0 |            0 |
    |   occurrence 1, per wf |        9.0 |         1.0 |           0.0 |      0.0 |       0.0 |        0.0 |         0.0 |       0.0 |        0.0 |          0.0 |
    |   occurrence 2, per wf |        2.0 |         0.0 |           0.0 |      0.0 |       0.0 |        0.0 |         0.0 |       0.0 |        0.0 |          0.0 |

    ### 1000 workflows

    |                  phase | intern hit | intern miss | intern bypass | text hit | text miss | syntax hit | syntax miss | probe hit | probe miss | probe bypass |
    | ---------------------: | ---------: | ----------: | ------------: | -------: | --------: | ---------: | ----------: | --------: | ---------: | -----------: |
    | before the runs, total |          0 |           0 |             0 |        0 |         0 |          0 |           0 |         0 |          0 |            0 |
    |   occurrence 1, per wf |        9.0 |         1.0 |           0.0 |      0.0 |       0.0 |        0.0 |         0.0 |       0.0 |        0.0 |          0.0 |
    |   occurrence 2, per wf |        2.0 |         0.0 |           0.0 |      0.0 |       0.0 |        0.0 |         0.0 |       0.0 |        0.0 |          0.0 |

    ## Acquisitions inside workflow runs

    | workflows | occurrence | acquisitions/wf | distinct nodes/wf | roots/wf | probe hits/wf | most acquisitions of one wf |
    | --------: | ---------: | --------------: | ----------------: | -------: | ------------: | --------------------------: |
    |       200 |          1 |            10.0 |               6.0 |      3.0 |           4.0 |                          12 |
    |       200 |          2 |             2.0 |               1.0 |      1.0 |           4.0 |                           2 |
    |      1000 |          1 |            10.0 |               6.0 |      3.0 |           4.0 |                          12 |
    |      1000 |          2 |             2.0 |               1.0 |      1.0 |           4.0 |                           2 |

    ## Workflows per interned node

    | workflows |       class | nodes | no wf % | 1 wf % | 2 to 10 wf % | more than 10 wf % | all wf % | mean wf per acquired node | node and wf pairs per wf |
    | --------: | ----------: | ----: | ------: | -----: | -----------: | ----------------: | -------: | ------------------------: | -----------------------: |
    |       200 | all classes |  1000 |    80.0 |   19.0 |          0.6 |               0.3 |      0.1 |                       5.0 |                      5.0 |
    |      1000 | all classes |  1800 |    44.4 |   55.0 |          0.3 |               0.2 |      0.1 |                       5.0 |                      5.0 |

    ### Acquisitions by the directory of their call site, 1000 workflows

    |                      directory of the call site | first occurrence/wf | last occurrence/wf | kept/wf |
    | ----------------------------------------------: | ------------------: | -----------------: | ------: |
    | packages/frames/src/shared/workflows/detection/ |                 8.0 |                0.0 |     8.0 |
    |                  packages/frames/src/shared/db/ |                 2.0 |                2.0 |     0.0 |
    |                                 all directories |                10.0 |                2.0 |     8.0 |

    ### Call sites of the acquisitions in the last occurrence, 1000 workflows

    |                                          call site | acquisitions/wf |
    | -------------------------------------------------: | --------------: |
    | packages/frames/src/shared/db/view_compiler.ts:447 |             2.0 |
    |                                      0 other sites |             0.0 |
    |                                          all sites |             2.0 |

    ## Bytes per workflow of owner counts and owner lists

    | workflows | kept roots/wf | kept distinct nodes/wf | kept acquisitions/wf | acquisitions per later run/wf | new interned nodes per wf | lower bound B/wf | list of distinct nodes B/wf | upper bound B/wf | upper bound growth per later run B/wf |
    | --------: | ------------: | ---------------------: | -------------------: | ----------------------------: | ------------------------: | ---------------: | --------------------------: | ---------------: | ------------------------------------: |
    |       200 |           2.0 |                    5.0 |                  8.0 |                           2.0 |                           |               16 |                          40 |                  |                                    16 |
    |      1000 |           2.0 |                    5.0 |                  8.0 |                           2.0 |                       1.0 |               16 |                          40 |               72 |                                    16 |

    ## Statement compiles

    | workflows | occurrence | invocation compiles | of instance statements | of new statement nodes | replayed | compiled | kept | kept on new statement nodes | replaced another view instance | dropped of the same instance | replayed % | kept/wf |
    | --------: | ---------: | ------------------: | ---------------------: | ---------------------: | -------: | -------: | ---: | --------------------------: | -----------------------------: | ---------------------------: | ---------: | ------: |
    |       200 |          1 |                 800 |                    600 |                    800 |        0 |      800 |  600 |                         600 |                              0 |                            0 |        0.0 |    3.00 |
    |       200 |          2 |                 800 |                    600 |                    200 |      600 |      200 |    0 |                           0 |                              0 |                            0 |       75.0 |    0.00 |
    |      1000 |          1 |                4000 |                   3000 |                   4000 |        0 |     4000 | 3000 |                        3000 |                              0 |                            0 |        0.0 |    3.00 |
    |      1000 |          2 |                4000 |                   3000 |                   1000 |     3000 |     1000 |    0 |                           0 |                              0 |                            0 |       75.0 |    0.00 |

    | workflows | host frames | workflows files | distinct statement nodes | invocations among them | invocations whose instance statement kept compiles of 1 view instance | of more than 1 |
    | --------: | ----------: | --------------: | -----------------------: | ---------------------: | --------------------------------------------------------------------: | -------------: |
    |       200 |           8 |              32 |                     1000 |                   1000 |                                                                   600 |              0 |
    |      1000 |           8 |              32 |                     5000 |                   5000 |                                                                  3000 |              0 |

    ## In-memory statements

    |                                                             count | 200 wf, occurrence 1, per wf | 200 wf, occurrences 2–2, per wf and occurrence | 1000 wf, occurrence 1, per wf | 1000 wf, occurrences 2–2, per wf and occurrence |
    | ----------------------------------------------------------------: | ---------------------------: | ---------------------------------------------: | ----------------------------: | ----------------------------------------------: |
    |                                                statement compiles |                            0 |                                              0 |                             0 |                                               0 |
    |                                 tryInMemoryQuery no_inline_tables |                            0 |                                              0 |                             0 |                                               0 |
    |                                         tryInMemoryQuery settings |                            0 |                                              0 |                             0 |                                               0 |
    |                                  tryInMemoryQuery database_tables |                            0 |                                              0 |                             0 |                                               0 |
    |                                         tryInMemoryQuery executed |                            0 |                                              0 |                             0 |                                               0 |
    |                                         tryInMemoryQuery accepted |                            0 |                                              0 |                             0 |                                               0 |
    |                                          tryInMemoryQuery refused |                            0 |                                              0 |                             0 |                                               0 |
    |                                     compositions, first of a plan |                            0 |                                              0 |                             0 |                                               0 |
    |                                        compositions after a close |                            0 |                                              0 |                             0 |                                               0 |
    |                                                         plannings |                            0 |                                              0 |                             0 |                                               0 |
    |                                                 plannings refused |                            0 |                                              0 |                             0 |                                               0 |
    |                                  plannings with a key seen before |                            0 |                                              0 |                             0 |                                               0 |
    |                                  key seen before, differs in none |                            0 |                                              0 |                             0 |                                               0 |
    |                            key seen before, differs in valueTypes |                            0 |                                              0 |                             0 |                                               0 |
    |                              key seen before, differs in presence |                            0 |                                              0 |                             0 |                                               0 |
    |                               key seen before, differs in schemas |                            0 |                                              0 |                             0 |                                               0 |
    |                     key seen before, differs in schemasAfterReset |                            0 |                                              0 |                             0 |                                               0 |
    |                      key seen before, differs in schemasNewObject |                            0 |                                              0 |                             0 |                                               0 |
    |                    key seen before, differs in schemasOtherFields |                            0 |                                              0 |                             0 |                                               0 |
    |                              key seen before, differs in settings |                            0 |                                              0 |                             0 |                                               0 |
    |                                        schema intern table resets |                            0 |                                              0 |                             0 |                                               0 |
    |                                                        SQL prints |                            0 |                                              0 |                             0 |                                               0 |
    |                          printed plans without a database request |                            0 |                                              0 |                             0 |                                               0 |
    |                                                 database requests |                            0 |                                              0 |                             0 |                                               0 |
    |                                   tables walks (referencedTables) |                            0 |                                              0 |                             0 |                                               0 |
    |                                           fragment programs found |                            0 |                                              0 |                             0 |                                               0 |
    |                                         fragment programs planned |                            0 |                                              0 |                             0 |                                               0 |
    |                                          kept statement plannings |                            0 |                                              0 |                             0 |                                               0 |
    |                                     kept statement plannings used |                            0 |                                              0 |                             0 |                                               0 |
    |                                          specialized plans cached |                            0 |                                              0 |                             0 |                                               0 |
    |                                       specialized plan cache hits |                            0 |                                              0 |                             0 |                                               0 |
    |                                           kept fragments composed |                            0 |                                              0 |                             0 |                                               0 |
    |                             kept fragments with free placeholders |                            0 |                                              0 |                             0 |                                               0 |
    |                                    kept free placeholders entries |                            0 |                                              0 |                             0 |                                               0 |
    |                kept free placeholders reads by a kept composition |                            0 |                                              0 |                             0 |                                               0 |
    |                       kept free placeholders reads by a statement |                            0 |                                              0 |                             0 |                                               0 |
    | kept fragments whose free placeholders no statement read (so far) |                            0 |                                              0 |                             0 |                                               0 |
    |                                   kept fragments with read tables |                            0 |                                              0 |                             0 |                                               0 |
    |                                          kept read tables entries |                            0 |                                              0 |                             0 |                                               0 |
    |                      kept read tables reads by a kept composition |                            0 |                                              0 |                             0 |                                               0 |
    |                             kept read tables reads by a statement |                            0 |                                              0 |                             0 |                                               0 |
    |       kept fragments whose read tables no statement read (so far) |                            0 |                                              0 |                             0 |                                               0 |
    |                                   distinct statement keys (total) |                            0 |                                              0 |                             0 |                                               0 |
    |                                                   engines (total) |                            0 |                                              0 |                             0 |                                               0 |"
  `);
});
