import { expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import { exprLocalStateSchema } from '@noemata/frames-schema/blocks/nodes/expressions/local_state/local_state_schema.ts';

const validate = blocksDocument.toValidator({ root: exprLocalStateSchema });

const INPUTS: Record<string, unknown> = {
  key: { key: 'sidebar_open', defaults: true },
  id: { id: 'manage_load_cpu', defaults: true, schema: { type: 'boolean' } },
  'key and id': { key: 'sidebar_open', id: 'manage_load_cpu' },
  'neither key nor id': { defaults: true },
  'mistyped field': { id: 'manage_load_cpu', default: true },
};

test('accepts exactly one of key and id', () => {
  const accepted = Object.entries(INPUTS)
    .filter(([, input]) => validate.validate({ '@expr/local_state': input }).valid)
    .map(([name]) => name);
  expect(accepted.sort()).toEqual(['id', 'key']);
});
