import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import { ASTReader } from '@noemata/sql/ast/ast_reader.ts';
import {
  AST_BOOLEAN,
  AST_INTEGER,
  AST_LIST_KIND,
  AST_STRING,
  AST_TRUE,
  astHeaderPayload,
  astKind,
  astPayload,
} from '@noemata/sql/ast/ast_words.ts';
import { ASTWriter } from '@noemata/sql/ast/ast_writer.ts';
import { createRegionOf } from '@noemata/sql/ast/testing/plain_region.ts';
import { AST_TAG, IDENTIFIER } from '../../../artifacts/ast_tags.ts';
import type { ClickHouseNode } from '../ast.ts';
import { encodeAST } from '../ast_encode.ts';
import { parseExpression } from '../parser.ts';

/**
 * Fragments with holes and references for tests, written from parsed SQL
 * text. In the text, the identifier `hole_N` stands for the hole of slot `N`
 * and the identifier `fragment_N` for a reference to the fragment at index
 * `N` of a list the test supplies. `encodeAST` writes the records and the
 * dialect flags of each tree; this module copies them with the placeholders
 * replaced.
 *
 * @module
 */

const PLACEHOLDER = /^(hole|fragment)_(\d+)$/;

/** Writes `tree` as one fragment of the writer's region, with its placeholders replaced. */
export function writeTemplate(
  writer: ASTWriter,
  tree: ClickHouseNode,
  fragments: readonly ASTFragment[] = [],
): ASTFragment {
  using scratch = createRegionOf(false, false);
  const encoded = encodeAST(new ASTWriter(scratch), tree);
  return writer.fragment((draft) => copyFragment(draft, encoded, fragments), null);
}

/**
 * Writes one fragment that reads `body` with `args`: the argument of each
 * slot is the expression of a SQL text, a list of such expressions, or
 * `null` for an absent argument.
 */
export function composeTemplate(
  writer: ASTWriter,
  body: ASTFragment,
  args: readonly (string | readonly string[] | null)[],
): ASTFragment {
  using scratch = createRegionOf(false, false);
  const scratchWriter = new ASTWriter(scratch);
  const expression = (draft: ASTWriter, sql: string): number =>
    copyFragment(draft, encodeAST(scratchWriter, parseExpression(sql)), []);
  return writer.fragment((draft) => {
    const list = draft.list(args.length);
    args.forEach((argument, slot) => {
      if (typeof argument === 'string') {
        draft.element(list, slot, expression(draft, argument));
      } else if (argument !== null) {
        const elements = draft.list(argument.length);
        argument.forEach((sql, index) => draft.element(elements, index, expression(draft, sql)));
        draft.element(list, slot, elements);
      }
    });
    return draft.composition(body, list);
  }, null);
}

/**
 * Copies the items of `encoded`, a fragment that `encodeAST` wrote, into the
 * fragment that `draft` is writing, with its flags, and returns the value
 * word of the copied root.
 */
function copyFragment(
  draft: ASTWriter,
  encoded: ASTFragment,
  fragments: readonly ASTFragment[],
): number {
  draft.flag(encoded.flags);
  return copyValue(draft, new ASTReader([encoded.region]), encoded.root, fragments);
}

/** Copies the value of the stored word `word` of the reader's one region; a placeholder becomes its hole or reference. */
function copyValue(
  draft: ASTWriter,
  reader: ASTReader,
  word: number,
  fragments: readonly ASTFragment[],
): number {
  switch (astKind(word)) {
    case AST_STRING:
      return draft.string(reader.text(0, word));
    case AST_BOOLEAN:
      return draft.boolean(word === AST_TRUE);
    case AST_INTEGER:
      return draft.integer(astPayload(word));
    case AST_LIST_KIND: {
      const offset = astPayload(word);
      const length = reader.length(0, offset);
      const list = draft.list(length);
      for (let index = 0; index < length; index++) {
        draft.element(
          list,
          index,
          copyValue(draft, reader, reader.element(0, offset, index), fragments),
        );
      }
      return list;
    }
    default: {
      const offset = astPayload(word);
      const replaced = placeholder(draft, reader, offset, fragments);
      if (replaced !== undefined) {
        return replaced;
      }
      const mask = astHeaderPayload(reader.regions[0]!.word(offset));
      const record = draft.record(reader.tag(0, offset), mask);
      for (let field = 0; mask >>> field !== 0; field++) {
        if ((mask & (1 << field)) !== 0) {
          draft.put(
            record,
            field,
            copyValue(draft, reader, reader.field(0, offset, field), fragments),
          );
        }
      }
      return record;
    }
  }
}

/** The value word of the placeholder that the record at `offset` is, or `undefined` for any other record. */
function placeholder(
  draft: ASTWriter,
  reader: ASTReader,
  offset: number,
  fragments: readonly ASTFragment[],
): number | undefined {
  if (reader.tag(0, offset) !== AST_TAG.identifier) {
    return undefined;
  }
  const parts = astPayload(reader.field(0, offset, IDENTIFIER.parts));
  const part = reader.length(0, parts) === 1 ? reader.element(0, parts, 0) : 0;
  const match = astKind(part) === AST_STRING ? PLACEHOLDER.exec(reader.text(0, part)) : null;
  if (match === null) {
    return undefined;
  }
  const index = Number(match[2]);
  return match[1] === 'hole' ? draft.hole(index) : draft.reference(fragments[index]!);
}
