import { JSONDocument } from '@noemata/cwd/json';

/**
 * A notebook cell's `@block/*` source, parsed through the shared
 * {@link JSONDocument} (jsonc-parser-backed) rather than `JSON.parse`. The cell
 * is strict JSON today — {@link JSONDocument.syntaxError} reports comments
 * and trailing commas — but routing the parse through the document makes JSONC
 * support a policy change at the call site (stop rejecting syntax errors), not a
 * parser swap, and yields located ("line L, column C") errors for free.
 */
export class BlockSourceDocument extends JSONDocument<unknown> {
  static fromText(text: string): BlockSourceDocument {
    return super._fromText<unknown, BlockSourceDocument>(text);
  }
}
