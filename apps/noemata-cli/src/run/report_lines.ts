import type { RunInspectable, RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import {
  isInMemoryQuery,
  querySourceLines,
} from '@noemata/frames/shared/debug/run_telemetry_utils.ts';
import {
  formatDurationAuto,
  getBytesFormatter,
  getNumberFormatter,
} from '@noemata/format/format_utils.ts';
import type { RunReport } from './run_report.ts';
import type { TablePreview } from './table_preview.ts';

const formatBytes = getBytesFormatter();
// Exact, not compact: comparing two runs is the point, and `17.4k` hides the
// difference between 17,399 and 17,401 rows.
const formatCount = getNumberFormatter({ compact: false, decimals: 0 });

/** Width the query statement is padded to, so the facts column lines up. */
const LABEL_WIDTH = 56;

/** Lines of a query's statement shown before the rest is elided. */
const LABEL_LINES = 3;

/** The headline: what ran, how long it took, and what it read. */
export function summaryLines(report: RunReport): string[] {
  const { stats } = report;
  const facts = [
    formatDurationAuto(report.durationMs),
    `${stats.queryCount} quer${stats.queryCount === 1 ? 'y' : 'ies'}`,
    `${formatDurationAuto(stats.dbTimeMs)} DB`,
  ];
  facts.push(...scanFacts(stats));

  if (stats.cachedQueryCount > 0) {
    // Kept out of `queryCount`, which is what the backend ran — so say they happened.
    facts.push(`${stats.cachedQueryCount} cached`);
  }
  if (stats.inMemoryQueryCount > 0) {
    // Named, not listed: the tree omits them, so say they happened.
    facts.push(`${stats.inMemoryQueryCount} in-memory`);
  }

  const lines = [
    report.telemetryRecording
      ? `${report.routeId} — ${facts.join(' · ')}`
      : // The counts would all read zero, which is indistinguishable from a
        // frame that issued nothing — so say what happened instead of printing
        // a total that means nothing.
        `${report.routeId} — ${formatDurationAuto(report.durationMs)} · query telemetry not recorded`,
  ];
  if (stats.timerange) {
    // Which window was used is never obvious — `--window` and the page's own
    // default look identical in the output — so say so.
    const source = report.window.requested ? 'requested' : 'page default';
    lines.push(
      `window ${new Date(stats.timerange.start).toISOString()} → ${new Date(
        stats.timerange.end,
      ).toISOString()} (${source})`,
    );
  }
  return lines;
}

/**
 * The failures, one per line: each error the engine caught, each query the
 * backend rejected, then the nodes a stuck render left behind.
 *
 * Rejected queries are listed even though the frame may have rendered cleanly
 * over them — a consumer that catches a failed query and degrades is exactly
 * the case where nothing else would say so.
 */
export function errorLines(report: RunReport): string[] {
  const lines = [
    ...report.viewIssues.map(
      (issue) => `view table "${issue.table}" does not resolve: ${firstLine(issue.message)}`,
    ),
    ...report.errors.map(
      (error) =>
        `${error.readablePath ?? report.routeId}${error.pointer ? ` [${error.pointer}]` : ''}: ${error.message}`,
    ),
    ...report.failedQueries.map(
      (failed) =>
        `${failed.owner}: query failed — ${failed.label}${failed.message ? `: ${firstLine(failed.message)}` : ''}`,
    ),
  ];
  if (!report.settled) {
    const pending = report.pendingNodes.length > 0 ? `: ${report.pendingNodes.join(', ')}` : '';
    lines.push(`did not settle${pending}`);
  }
  return lines;
}

function firstLine(message: string): string {
  return message.split('\n')[0].trim();
}

/**
 * The inspectable tree as box-drawing lines — each block, then each backend
 * query it ran with what that query cost. Blocks that ran nothing are omitted,
 * so the tree stays proportional to the work rather than to the page.
 *
 * In-memory queries are left out: they never reach the backend, cost
 * microseconds, and come in numbers — listing them buries the queries that
 * actually cost something. The headline still counts them, and the JSON report
 * keeps every one.
 */
export function treeLines(inspectables: readonly RunInspectable[]): string[] {
  const lines: string[] = [];

  const walk = (node: RunInspectable, prefix: string, isLast: boolean, depth: number): void => {
    if (lines.length > 0) {
      // A gap before each block, so a block and its queries read as one group
      // rather than as an undifferentiated wall — which is what wrapping
      // statements over three lines otherwise produces. A nested block carries
      // the connector down through the gap, since the branch continues into it.
      lines.push(depth === 0 ? '' : `${prefix}│`);
    }
    const connector = depth === 0 ? '' : isLast ? '└─ ' : '├─ ';
    lines.push(`${prefix}${connector}${node.id}`);

    const childPrefix = depth === 0 ? '' : `${prefix}${isLast ? '   ' : '│  '}`;
    const entries: (RunQuery | RunInspectable)[] = [
      ...node.queries.filter((query) => !isInMemoryQuery(query)),
      ...node.children.filter(hasWork),
    ];
    entries.forEach((entry, index) => {
      const last = index === entries.length - 1 && node.errors.length === 0;
      if (isQuery(entry)) {
        const [head, ...rest] = queryLines(entry);
        lines.push(`${childPrefix}${last ? '└─ ' : '├─ '}${head}`);
        // Continuations sit under the statement's first character, so a
        // wrapped query reads as one block against the tree's spine.
        const continuation = `${childPrefix}${last ? '   ' : '│  '}`;
        for (const line of rest) {
          lines.push(`${continuation}${line}`);
        }
        return;
      }
      walk(entry, childPrefix, last, depth + 1);
    });
    // Errors last, so the block's work reads top to bottom and the failure it
    // ended in is the line your eye stops on.
    node.errors.forEach((error, index) => {
      const last = index === node.errors.length - 1;
      lines.push(
        `${childPrefix}${last ? '└─ ' : '├─ '}✘ ${error.name}: ${firstLine(error.message)}`,
      );
    });
  };

  const roots = inspectables.filter(hasWork);
  roots.forEach((node, index) => {
    walk(node, '', index === roots.length - 1, 0);
  });
  return lines;
}

/**
 * A query as its statement wrapped over up to {@link LABEL_LINES} lines, with
 * the cost facts on the first. Statements run well past one line and the
 * interesting part — the FROM, the GROUP BY — is rarely on it, so clipping to
 * one hides exactly what you opened the report to read.
 */
function queryLines(query: RunQuery): string[] {
  const statement = querySourceLines(query).join(' ') || query.id;
  const shown = wrap(statement, LABEL_WIDTH, LABEL_LINES + 1);
  const elided = shown.length > LABEL_LINES;
  if (elided) {
    shown.length = LABEL_LINES;
    const last = shown.length - 1;
    // `wrap` already fits every line to the width, so the ellipsis needs room
    // made for it rather than a second clip (which would print two of them).
    shown[last] = `${shown[last].slice(0, LABEL_WIDTH - 2).trimEnd()} …`;
  }

  const facts = [formatDurationAuto(query.end - query.start), ...scanFacts(query)];
  if (query.serverElapsedMs !== undefined) {
    facts.push(`${formatDurationAuto(query.serverElapsedMs)} server`);
  }
  if (query.memoryBytes !== undefined) {
    facts.push(`${formatBytes(query.memoryBytes)} peak`);
  }
  if (query.cache !== undefined) {
    facts.push(query.cache);
  }
  if (query.status !== 'ok') {
    facts.push(query.status);
  }

  const [head, ...rest] = shown;
  return [`${head.padEnd(LABEL_WIDTH)}  ${facts.join(' · ')}`, ...rest];
}

/**
 * Greedy word wrap at `width`, stopping once `maxLines` are in hand — a
 * compiled statement runs to kilobytes and the caller keeps only the first
 * few. A token longer than the width (a long quoted identifier) is hard-broken
 * rather than allowed to run into the facts column.
 */
function wrap(text: string, width: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = '';
  const flush = (): void => {
    if (line.length > 0) {
      lines.push(line);
      line = '';
    }
  };

  for (const word of text.split(' ')) {
    if (lines.length >= maxLines) {
      return lines;
    }
    let token = word;
    while (token.length > width) {
      flush();
      lines.push(token.slice(0, width));
      token = token.slice(width);
    }
    if (line.length === 0) {
      line = token;
    } else if (line.length + 1 + token.length <= width) {
      line = `${line} ${token}`;
    } else {
      flush();
      line = token;
    }
  }
  flush();
  return lines;
}

/**
 * Whether this subtree issued a backend query or recorded an error — otherwise
 * there is nothing to show, in-memory queries being omitted from the tree.
 */
function hasWork(node: RunInspectable): boolean {
  return (
    node.queries.some((query) => !isInMemoryQuery(query)) ||
    node.errors.length > 0 ||
    node.children.some(hasWork)
  );
}

/** A query and an inspectable are both plain objects; only a query carries SQL. */
function isQuery(entry: RunQuery | RunInspectable): entry is RunQuery {
  return 'compiledSQL' in entry;
}

/** What the backend scanned, when it said — shared by the headline and each query. */
function scanFacts(source: { scannedRows?: number; scannedBytes?: number }): string[] {
  const facts: string[] = [];
  if (source.scannedRows !== undefined) {
    facts.push(`${formatCount(source.scannedRows)} rows`);
  }
  if (source.scannedBytes !== undefined) {
    facts.push(formatBytes(source.scannedBytes));
  }
  return facts;
}

/**
 * The result table as aligned columns — what `--sql` / `--expr` are usually run
 * to see. Values are the strings the table displayed, so a formatted column
 * reads here exactly as it would in the app.
 */
export function previewLines(preview: TablePreview): string[] {
  if (preview.columns.length === 0) {
    return ['(no columns)'];
  }
  const widths = preview.columns.map((column, index) =>
    Math.max(column.length, ...preview.rows.map((row) => (row[index] ?? '').length)),
  );
  const line = (cells: readonly string[]): string =>
    cells
      .map((cell, index) => (cell ?? '').padEnd(widths[index]))
      .join('  ')
      .trimEnd();

  const lines = [line(preview.columns), ...preview.rows.map(line)];
  if (preview.rows.length === 0) {
    lines.push('(no rows)');
  } else if (preview.pagination !== null) {
    // Say which rows the page holds, so one page does not read as the whole result.
    lines.push(`… ${preview.pagination}`);
  }
  return lines;
}
