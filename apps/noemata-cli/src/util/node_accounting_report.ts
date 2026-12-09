import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  enableNodeAccounting,
  formatNodeAccountingReport,
  serializeNodeAccountingReport,
} from '@noemata/sql/node_accounting.ts';

/** Site rows in the stderr summary; the JSON report holds every site. */
const SUMMARY_SITES = 40;

/**
 * Enables node accounting and, when the process exits, writes the JSON
 * report to `file` and a summary to stderr. Removes
 * `NOEMATA_NODE_ACCOUNTING` from the environment, so child processes do not
 * write their reports to the same file.
 */
export function recordNodeAccounting(file: string): void {
  const path = resolve(file);
  delete process.env.NOEMATA_NODE_ACCOUNTING;
  const accounting = enableNodeAccounting();
  process.on('exit', () => {
    const report = accounting.report();
    writeFileSync(path, serializeNodeAccountingReport(report));
    process.stderr.write(formatNodeAccountingReport(report, SUMMARY_SITES));
    process.stderr.write(`Node accounting report: ${path}\n`);
  });
}
