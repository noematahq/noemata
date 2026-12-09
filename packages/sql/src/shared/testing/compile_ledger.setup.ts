import { appendFileSync } from 'node:fs';
import { setCompileLedger } from '../compile/compile_ledger.ts';

// Appends one JSON line per compile to the file NOEMATA_COMPILE_LEDGER names.
const path = process.env.NOEMATA_COMPILE_LEDGER;
if (path !== undefined && path !== '') {
  setCompileLedger((entry) => {
    appendFileSync(path, `${JSON.stringify(entry)}\n`);
  });
}
