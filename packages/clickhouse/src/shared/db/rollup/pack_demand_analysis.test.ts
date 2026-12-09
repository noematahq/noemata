import { expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planDemandRecord } from '@noemata/frames/shared/db/plan_demand_record.ts';
import { analyzePlanDemand } from '@noemata/frames/shared/db/resources/plan_demand_analysis.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import { bucketIntervalFrom, intervalToMs } from '@noemata/std/timerange/timerange_utils.ts';
import { CLICKHOUSE_COMPILER_DRIVER } from '../../testing/clickhouse_compiler_driver.ts';
import {
  PACK_OCCURRENCE_END,
  PackRouting,
  packFilesWithRollups,
} from '../../testing/pack_routing.ts';

/** The declaration of a rollup variant's owner, `<path>#<key>/<variant>`, without the variant. */
function declarationOf(owner: string): string {
  return owner.slice(0, owner.lastIndexOf('/'));
}

/**
 * For every threshold, changes and burn rate detector of the packs, with
 * every pack rollup enabled: the rollup declarations the routed compile of
 * its evaluation statement reads, against the declarations that
 * `analyzePlanDemand` reports as answering a level of the statement's plan
 * demand record. The record comes from a compile with nothing installed, and
 * its levels compile under the bucket width and window of the statement's
 * root context. The summary pins the disagreements as they are.
 */
it(
  'compares the rollups the analysis of plan demand records reports with the rollups routing reads',
  { timeout: 120_000 },
  async () => {
    using routing = await PackRouting.create(packFilesWithRollups());
    const recording = new ViewCompiler(CLICKHOUSE_COMPILER_DRIVER, () => undefined, {
      now: () => PACK_OCCURRENCE_END,
    });
    const { entries } = await routing.store.listWorkflows(undefined, 'all');
    const summary = {
      statements: 0,
      recorded: 0,
      levels: 0,
      refused_levels: 0,
      unbound_levels: 0,
      agree: 0,
      disagreements: [] as {
        statement: string;
        routed: string[];
        analyzed: string[];
        skip_codes: string[];
      }[],
    };
    for (const entry of entries.toSorted((a, b) => a.ref.localeCompare(b.ref))) {
      const statement = await routing.statement(entry, PACK_OCCURRENCE_END);
      if (typeof statement === 'string') {
        continue;
      }
      const { host, lowered } = statement;
      const { context } = lowered;
      const timerange = context.timerange;
      let routed: Set<string>;
      let levels;
      try {
        routed = new Set(
          routing.compiler
            .compileStatement(host, lowered.node, context)
            .resources.uses.flatMap((use) =>
              'rollup' in use ? [declarationOf(use.rollup.owner.declaration)] : [],
            ),
        );
        levels = planDemandRecord(
          'plan',
          recording.compileStatement(host, lowered.node, context).resources,
          clickhouseDialect,
        ).levels;
      } catch {
        continue;
      }
      summary.statements += 1;
      if (levels.length > 0) {
        summary.recorded += 1;
      }
      summary.levels += levels.length;
      const analyzed = new Set<string>();
      const codes = new Set<string>();
      for (const level of levels) {
        if ('refused' in level) {
          summary.refused_levels += 1;
          codes.add(`refused ${level.refused}`);
        }
      }
      if (timerange !== undefined && levels.length > 0) {
        const bucket = bucketIntervalFrom(context);
        const analysis = analyzePlanDemand({
          driver: CLICKHOUSE_COMPILER_DRIVER,
          instance: host,
          declarations: null,
          groups: [
            {
              levels,
              bucketMs: bucket === undefined ? null : intervalToMs(bucket),
              window: { start: timerange.start, end: timerange.end },
            },
          ],
        });
        for (const level of analysis.groups[0]!.levels) {
          if (!('declarations' in level)) {
            continue;
          }
          if (level.unbound_placeholders.length > 0) {
            summary.unbound_levels += 1;
          }
          for (const outcome of level.declarations) {
            if (outcome.kind !== 'rollup') {
              continue;
            }
            if ('answers' in outcome) {
              analyzed.add(outcome.declaration);
            } else if (routed.has(outcome.declaration)) {
              for (const { code } of outcome.skipped) {
                codes.add(code);
              }
            }
          }
        }
      }
      const agree =
        routed.size === analyzed.size &&
        [...routed].every((declaration) => analyzed.has(declaration));
      if (agree) {
        summary.agree += 1;
        continue;
      }
      summary.disagreements.push({
        statement: `${entry.path}#${entry.name}`,
        routed: [...routed].sort(),
        analyzed: [...analyzed].sort(),
        skip_codes: [...codes].sort(),
      });
    }
    expect(summary).toMatchSnapshot();
  },
);
