import type { ReportFormat } from '../types.ts';
import type { CpuSummary } from './cpu_summary.ts';
import type { HeapSummary } from './heap_summary.ts';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) {
    return String(bytes);
  }
  if (bytes < 0) {
    return `-${formatBytes(-bytes)}`;
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) {
    return String(ms);
  }
  if (ms < 0) {
    return `-${formatMs(-ms)}`;
  }
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)}s`;
  }
  if (ms >= 1) {
    return `${ms.toFixed(1)}ms`;
  }
  return `${(ms * 1000).toFixed(0)}µs`;
}

function shortenFile(file: string): string {
  if (!file) {
    return '<unknown>';
  }
  if (file.startsWith('file://')) {
    return file.slice('file://'.length);
  }
  return file;
}

/**
 * Render a `file:line` location. V8 emits `lineNumber: -1` for native
 * and other builtin call frames; hide the line component in those cases
 * so we don't print fake source pointers like `<unknown>:0`.
 */
function formatLocation(file: string, line: number): string {
  const shortFile = shortenFile(file);
  if (!Number.isFinite(line) || line < 0) {
    return shortFile;
  }
  return `${shortFile}:${line + 1}`;
}

/** Escapes pipes and replaces newlines in a Markdown table cell. */
function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

interface Column<R> {
  header: string;
  align: 'left' | 'right';
  value: (row: R) => string;
}

interface Section<R> {
  title: string;
  rows: R[];
  columns: Column<R>[];
}

function renderTextTable<R>(rows: R[], columns: Column<R>[]): string {
  if (rows.length === 0) {
    return '(no rows)';
  }
  const cells = rows.map((row) => columns.map((c) => c.value(row)));
  const widths = columns.map((c, i) =>
    Math.max(c.header.length, ...cells.map((row) => row[i].length)),
  );
  const sep = widths.map((w) => '-'.repeat(w)).join('  ');
  const header = columns.map((c, i) => c.header.padEnd(widths[i])).join('  ');
  const body = cells
    .map((row) =>
      row
        .map((cell, i) =>
          columns[i].align === 'right' ? cell.padStart(widths[i]) : cell.padEnd(widths[i]),
        )
        .join('  '),
    )
    .join('\n');
  return `${header}\n${sep}\n${body}`;
}

function renderMarkdownTable<R>(rows: R[], columns: Column<R>[]): string {
  if (rows.length === 0) {
    return '_(no rows)_';
  }
  const header = `| ${columns.map((c) => c.header).join(' | ')} |`;
  const align = `| ${columns.map((c) => (c.align === 'right' ? '---:' : ':---')).join(' | ')} |`;
  const body = rows
    .map((row) => `| ${columns.map((c) => escapeMarkdownCell(c.value(row))).join(' | ')} |`)
    .join('\n');
  return `${header}\n${align}\n${body}`;
}

/**
 * Generic summary renderer. The text/markdown layouts only differ in
 * how the header lines, section titles, and table rows are wrapped;
 * the data shape (`Section<R>[]` + `headerLines`) is identical.
 */
function renderSummary(
  title: string,
  headerLines: string[],
  sections: Section<unknown>[],
  format: ReportFormat,
): string {
  if (format === 'markdown') {
    const blocks: string[] = [`## ${title}`, '', headerLines.map((l) => `- ${l}`).join('\n')];
    for (const section of sections) {
      blocks.push(
        '',
        `### ${section.title}`,
        '',
        renderMarkdownTable(section.rows, section.columns),
      );
    }
    blocks.push('');
    return blocks.join('\n');
  }
  const blocks: string[] = [title, headerLines.join('\n')];
  for (const section of sections) {
    blocks.push('', section.title, renderTextTable(section.rows, section.columns));
  }
  return blocks.join('\n');
}

/** Render a CPU summary in the requested format. */
export function renderCpuSummary(summary: CpuSummary, format: ReportFormat): string {
  if (format === 'json') {
    return JSON.stringify(summary, null, 2);
  }

  const fnColumns: Column<CpuSummary['byFunction'][number]>[] = [
    { header: 'self', align: 'right', value: (r) => formatMs(r.selfMs) },
    { header: 'self%', align: 'right', value: (r) => `${r.selfPct.toFixed(1)}%` },
    { header: 'total', align: 'right', value: (r) => formatMs(r.totalMs) },
    { header: 'total%', align: 'right', value: (r) => `${r.totalPct.toFixed(1)}%` },
    { header: 'function', align: 'left', value: (r) => r.function || '(anonymous)' },
    { header: 'location', align: 'left', value: (r) => formatLocation(r.file, r.line) },
  ];
  const fileColumns: Column<CpuSummary['byFile'][number]>[] = [
    { header: 'self', align: 'right', value: (r) => formatMs(r.selfMs) },
    { header: 'self%', align: 'right', value: (r) => `${r.selfPct.toFixed(1)}%` },
    { header: 'file', align: 'left', value: (r) => shortenFile(r.file) },
  ];

  return renderSummary(
    'CPU profile summary',
    [
      `duration: ${formatMs(summary.durationMs)}`,
      `samples:  ${summary.sampleCount}`,
      `work:     ${formatMs(summary.workMs)}`,
      `idle:     ${formatMs(summary.pseudo.idleMs)}`,
      `program:  ${formatMs(summary.pseudo.programMs)}`,
      `gc:       ${formatMs(summary.pseudo.gcMs)}`,
    ],
    [
      { title: 'Top by self time', rows: summary.byFunction, columns: fnColumns },
      { title: 'Top by file', rows: summary.byFile, columns: fileColumns },
    ] as Section<unknown>[],
    format,
  );
}

/** Render a heap summary in the requested format. */
export function renderHeapSummary(summary: HeapSummary, format: ReportFormat): string {
  if (format === 'json') {
    return JSON.stringify(summary, null, 2);
  }

  const fnColumns: Column<HeapSummary['byFunction'][number]>[] = [
    { header: 'self', align: 'right', value: (r) => formatBytes(r.selfBytes) },
    { header: 'self%', align: 'right', value: (r) => `${r.selfPct.toFixed(1)}%` },
    { header: 'total', align: 'right', value: (r) => formatBytes(r.totalBytes) },
    { header: 'total%', align: 'right', value: (r) => `${r.totalPct.toFixed(1)}%` },
    { header: 'function', align: 'left', value: (r) => r.function || '(anonymous)' },
    { header: 'location', align: 'left', value: (r) => formatLocation(r.file, r.line) },
  ];
  const fileColumns: Column<HeapSummary['byFile'][number]>[] = [
    { header: 'self', align: 'right', value: (r) => formatBytes(r.selfBytes) },
    { header: 'self%', align: 'right', value: (r) => `${r.selfPct.toFixed(1)}%` },
    { header: 'file', align: 'left', value: (r) => shortenFile(r.file) },
  ];

  return renderSummary(
    'Heap profile summary',
    [`total:    ${formatBytes(summary.totalBytes)}`],
    [
      { title: 'Top by self bytes', rows: summary.byFunction, columns: fnColumns },
      { title: 'Top by file', rows: summary.byFile, columns: fileColumns },
    ] as Section<unknown>[],
    format,
  );
}
