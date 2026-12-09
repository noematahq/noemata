import { expect, it } from 'vitest';
import { FILE_KINDS } from '@noemata/frames-store/file_kinds.ts';
import { serializeSchemaDocuments } from '@noemata/frames-schema/schema_document_set.ts';

it('names a schema document for every file kind and its overlay', () => {
  const written = new Set(serializeSchemaDocuments().map(({ fileName }) => fileName));
  const expected = FILE_KINDS.flatMap((kind) => [
    kind.schemaFile,
    ...(kind.overrideSchemaFile === null ? [] : [kind.overrideSchemaFile]),
  ]);
  expect(expected.filter((file) => !written.has(file))).toEqual([]);
});
