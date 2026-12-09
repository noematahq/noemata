import { ts } from '@noemata/tinyschema';

/** Schema document for SQL fragments and structured queries. */
export const dbDocument = ts.document({ $id: 'db.json', draft: 'draft/2019-09' });
