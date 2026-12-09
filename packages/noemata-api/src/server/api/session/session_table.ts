import type { UniqueKeyStorageTable } from '@noemata/client/storage/unique_key_table.ts';

/**
 * Retains sessions for 7 days, longer than the default `api.session.lifetime`
 * of 24 hours. This also removes sign-out tombstones, which the one-arg
 * `ReplacingMergeTree` does not remove on its own. Sessions are written at
 * sign-in, so retention starts then.
 */
const SESSION_RETENTION_DAYS = 7;

type SessionTable = UniqueKeyStorageTable<
  {
    sid: {
      nullable: false;
      type: 'keyword';
    };
    session: {
      type: 'text';
      nullable: false;
    };
  },
  ['sid']
>;

export const sessionTable: SessionTable = {
  name: 'sessions',
  columns: {
    sid: {
      nullable: false,
      type: 'keyword',
    },
    session: {
      nullable: false,
      type: 'text',
    },
  },
  keys: ['sid'],
  retention: { expire_after: { days: SESSION_RETENTION_DAYS } },
};
