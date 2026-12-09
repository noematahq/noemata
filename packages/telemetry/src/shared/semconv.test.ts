import { describe, expect, it } from 'vitest';
import { DB_QUERY_KIND_CLASS, type DBQueryKind } from '@noemata/std/db_work.ts';
import {
  ATTR_NOEMATA_DB_QUERY_KIND,
  ATTR_NOEMATA_DB_WORK_CLASS,
  workAttributes,
} from './semconv.ts';

describe('workAttributes', () => {
  it('writes the kind alongside the class it schedules as', () => {
    // Both, always: the queue metrics are sliced by class, and a class that is
    // queueing when it should not be is only traceable back to a policy table if
    // the kind is there too.
    expect(workAttributes({ kind: 'autocomplete' })).toEqual({
      [ATTR_NOEMATA_DB_QUERY_KIND]: 'autocomplete',
      [ATTR_NOEMATA_DB_WORK_CLASS]: 'interactive',
    });
  });

  it('covers every kind the policy table declares', () => {
    // A kind added to the vocabulary without a class would stamp `undefined` here
    // and quietly produce an unsliceable series.
    const stamped = Object.fromEntries(
      (Object.keys(DB_QUERY_KIND_CLASS) as DBQueryKind[])
        .sort()
        .map((kind) => [kind, workAttributes({ kind })[ATTR_NOEMATA_DB_WORK_CLASS]]),
    );
    expect(stamped).toEqual({
      action: 'foreground',
      admin: 'foreground',
      autocomplete: 'interactive',
      coordination: 'foreground',
      file_store: 'foreground',
      panel: 'foreground',
      schema: 'interactive',
      workflow: 'background',
    });
  });
});
