import { q } from '../query_node.ts';

/**
 * The interning table of the documents and nodes that a test builds outside a
 * frame store: a child of the process table, as the table a frame store owns.
 * A test or a test helper passes `testInterning.cached` where production code
 * passes the builders of the store. A test that checks what a table holds
 * creates its own with `q.table()`.
 */
export const testInterning = q.table();
