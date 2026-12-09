import type { ASTFragment } from '../ast_fragment.ts';
import { ASTReader } from '../ast_reader.ts';
import type { ASTRegion } from '../ast_region.ts';
import {
  AST_BOOLEAN,
  AST_INTEGER,
  AST_LIST_KIND,
  AST_PARAMETER,
  AST_PARAMETER_FIELDS,
  AST_STRING,
  AST_TRUE,
  astKind,
  astPayload,
} from '../ast_words.ts';
import type { ASTWriter } from '../ast_writer.ts';

/** The tag of the test shape, which has the fields `name`, `items` and `flag`. */
export const NODE = 8;
export const NODE_FIELDS = { name: 0, items: 1, flag: 2 } as const;

/** A tree that {@link writeTree} writes: a node, a list, a string, a boolean, or a draft word. */
export type Tree =
  | string
  | boolean
  | readonly Tree[]
  | { name?: Tree; items?: Tree; flag?: Tree }
  | { word: number };

/** Writes `tree` into the fragment that `writer` is writing and returns its value word. */
export function writeTree(writer: ASTWriter, tree: Tree): number {
  if (typeof tree === 'string') {
    return writer.string(tree);
  }
  if (typeof tree === 'boolean') {
    return writer.boolean(tree);
  }
  if (Array.isArray(tree)) {
    const list = writer.list(tree.length);
    tree.forEach((element: Tree, index) => writer.element(list, index, writeTree(writer, element)));
    return list;
  }
  if ('word' in tree) {
    return tree.word;
  }
  const node = tree as { name?: Tree; items?: Tree; flag?: Tree };
  const fields = [node.name, node.items, node.flag];
  const record = writer.record(
    NODE,
    fields.reduce<number>((mask, field, index) => mask | (field === undefined ? 0 : 1 << index), 0),
  );
  fields.forEach((field, index) => {
    if (field !== undefined) {
      writer.put(record, index, writeTree(writer, field));
    }
  });
  return record;
}

/** Writes the tree that `build` returns as one fragment of the writer's region. */
export function treeFragment(writer: ASTWriter, build: (writer: ASTWriter) => Tree): ASTFragment {
  return writer.fragment((draft) => writeTree(draft, build(draft)), null);
}

/** The resolved value `word` as a plain structure. */
function serialize(reader: ASTReader, region: number, environment: number, word: number): unknown {
  switch (astKind(word)) {
    case 0:
      return undefined;
    case AST_STRING:
      return reader.text(region, word);
    case AST_BOOLEAN:
      return word === AST_TRUE;
    case AST_INTEGER:
      return astPayload(word);
    case AST_LIST_KIND: {
      const elements = reader.elements(region, environment, word, []);
      const list: unknown[] = [];
      for (let at = 0; at < elements.length; at += 3) {
        list.push(serialize(reader, elements[at]!, elements[at + 2]!, elements[at + 1]!));
      }
      return list;
    }
    default: {
      const offset = astPayload(word);
      if (reader.tag(region, offset) === AST_PARAMETER) {
        return {
          parameter: reader.integer(region, offset, environment, AST_PARAMETER_FIELDS.position),
          type: reader.string(region, offset, environment, AST_PARAMETER_FIELDS.type),
          float: reader.boolean(region, offset, environment, AST_PARAMETER_FIELDS.float),
        };
      }
      const out: Record<string, unknown> = {};
      for (const [name, field] of Object.entries(NODE_FIELDS)) {
        const value = reader.value(region, offset, environment, field);
        if (value !== 0) {
          out[name] = serialize(reader, reader.region, reader.environment, value);
        }
      }
      return out;
    }
  }
}

/** The tree of `root`, read with `regions`, as a plain structure. */
export function readTree(root: ASTFragment, regions: readonly ASTRegion[]): unknown {
  const reader = new ASTReader(regions);
  const word = reader.root(root);
  return serialize(reader, reader.region, reader.environment, word);
}
