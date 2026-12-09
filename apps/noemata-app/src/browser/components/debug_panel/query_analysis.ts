import type {
  NotAnalyzed,
  ResourceAnalysisRow,
  ResourceAnalyzeResult,
} from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { parseEntryRef } from '@noemata/frames/shared/catalog/entry_ref.ts';
import { resourcePageHref, resourceRefName } from './usage_page_href.ts';

/** A declaration that `resource/analyze` reported for a query's plan. */
export interface AnalyzedDeclaration {
  /** Declaration reference, `<resources file>#<key>`. */
  ref: string;
  /** The entry key of {@link ref}. */
  name: string;
  kind: ResourceAnalysisRow['kind'];
  /** The declaration's resource page, which holds its Enabled switch; `null` when no bound frame hosts its file. */
  href: string | null;
}

/** A rollup declaration skipped for a query's plan, with the skip code and its meaning. */
export interface SkippedDeclaration extends AnalyzedDeclaration {
  code: string;
  meaning: string;
}

/** What `resource/analyze` reports for the plan of one query. */
export interface QueryAnalysis {
  /** Enabled declarations that answer the plan. */
  answers: AnalyzedDeclaration[];
  /** Disabled declarations that would answer the plan if enabled. */
  wouldAnswer: AnalyzedDeclaration[];
  /** Rollup declarations skipped for the plan, by each code listed in {@link SKIP_CODE_MEANINGS}. */
  skipped: SkippedDeclaration[];
  /** Why the analysis did not analyze the plan or one of its levels. */
  notAnalyzed: NotAnalyzed['reason'][];
}

/**
 * The meaning of each skip code that names something the user can change in
 * the rollup declaration or the query. Codes that say the declaration does
 * not apply to the query's view table (`not_reachable`, `no_view_table`,
 * `not_candidate`), that another rollup answers the level (`coarser`,
 * `raw_edges`), or that the compile reported no refusal (`not_read`,
 * `disabled`) are left out.
 */
export const SKIP_CODE_MEANINGS: Readonly<Record<string, string>> = {
  not_alone: 'The level reads the table beside another relation, such as a join or a subquery.',
  inline_expression:
    'The level reads an expression that no name of the view table answers, such as an inline aggregate call, SQL text, a window function, or `*`.',
  unreadable:
    "The view table cannot read the rollup's recorded definition, or the rollup was installed from another definition of its declaration.",
  timestamp: "The level's view table has no timestamp, or another one than the rollup buckets.",
  ungrouped: 'The level reads rows without grouping or aggregating them.',
  grouping_keys: 'The level groups by grouping sets whose keys read a common name.',
  dimension:
    'The level reads a name outside an aggregate that no dimension of the rollup stores, or that the rollup stores with another definition.',
  measure:
    'The level reads an aggregate or measure that the rollup does not store, or stores with another definition.',
  rollup_filter:
    "The rollup keeps rows that the level does not filter by, or the level's table filters by a name that no dimension stores.",
  output_name: 'An output column of the level has the name of a column that the rollup read reads.',
  not_ready: 'The rollup is not ready.',
  retired: 'The rollup is retired.',
  grain: "The rollup's grain does not divide the level's bucket.",
  no_window: 'The level has no time window.',
  window_edges: 'The window contains no whole rollup bucket.',
  not_covered: 'The rollup does not hold the whole buckets of the window after its retention.',
  not_installable: 'Installation refuses the declaration or one of its variants.',
};

/**
 * Maps the result of `resource/analyze` over the one plan `plan` to what the
 * query drawer lists. `frameOf` returns the frame ID of the frame that hosts
 * a resources file, or `null`, and gives each declaration its resource page.
 * A declaration that answers `plan` is listed under `answers` when enabled
 * and under `wouldAnswer` when disabled. A rollup declaration that answers no
 * level of `plan` is listed under `skipped` once for each code in
 * {@link SKIP_CODE_MEANINGS}. Each list keeps the order of the result.
 */
export function queryAnalysis(
  result: ResourceAnalyzeResult,
  plan: string,
  frameOf: (path: string) => string | null,
): QueryAnalysis {
  const declaration = (row: ResourceAnalysisRow): AnalyzedDeclaration => {
    const path = parseEntryRef(row.ref)?.path;
    const frameId = path === undefined ? null : frameOf(path);
    return {
      ref: row.ref,
      name: resourceRefName(row.ref),
      kind: row.kind,
      href: frameId === null ? null : resourcePageHref(frameId, row.ref),
    };
  };
  const analysis: QueryAnalysis = { answers: [], wouldAnswer: [], skipped: [], notAnalyzed: [] };
  for (const row of result.declarations) {
    if (row.answered.some((answered) => answered.plan === plan)) {
      (row.enabled ? analysis.answers : analysis.wouldAnswer).push(declaration(row));
      continue;
    }
    if (row.kind !== 'rollup') {
      continue;
    }
    for (const { code } of row.skipped) {
      if (Object.hasOwn(SKIP_CODE_MEANINGS, code)) {
        analysis.skipped.push({ ...declaration(row), code, meaning: SKIP_CODE_MEANINGS[code] });
      }
    }
  }
  analysis.notAnalyzed = result.not_analyzed.map(({ reason }) => reason);
  return analysis;
}
