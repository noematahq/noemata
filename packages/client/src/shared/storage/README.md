# Storage Abstractions

Database-agnostic table abstractions for structured document storage. Defines the schema and CRUD contract; database clients (e.g. ClickHouse) implement the concrete I/O.

## Concepts

### Column types

Columns are declared with a `type` and `nullable` flag:

```ts
type PrimitiveColumnType = 'keyword' | 'text' | 'datetime' | 'boolean';
type ColumnType = PrimitiveColumnType | { array: PrimitiveColumnType };
```

TypeScript inference maps column definitions to document field types automatically:

| Column type            | TS type     |
| ---------------------- | ----------- |
| `'keyword'` / `'text'` | `string`    |
| `'datetime'`           | `string`    |
| `'boolean'`            | `boolean`   |
| `{ array: 'keyword' }` | `string[]`  |
| `{ array: 'boolean' }` | `boolean[]` |

### Table definitions

A `StorageTableBase` pairs a table name with a column map. `UniqueKeyStorageTable` extends it with a `keys` array identifying the columns that form the unique identity (hashed to `_id` by the database).

```ts
const MY_TABLE = {
  name: 'my_table',
  keys: ['user_id'] as const,
  columns: {
    user_id: { type: 'keyword', nullable: false },
    name: { type: 'text', nullable: false },
    active: { type: 'boolean', nullable: false },
    tags: { type: { array: 'keyword' } as const, nullable: false },
  },
} as const satisfies UniqueKeyStorageTable;
```

### Client interface

`UniqueKeyStorageTableClient<TTable>` provides fully typed CRUD:

| Method                  | Purpose                                   |
| ----------------------- | ----------------------------------------- |
| `has(keys)`             | Check if a document exists                |
| `get(keys)`             | Retrieve a document (throws on not found) |
| `insert(document)`      | Insert or upsert a document               |
| `insertMany(documents)` | Batch insert                              |
| `delete(keys)`          | Soft-delete via tombstone                 |
| `list()`                | List all non-deleted documents            |

## Implementation: ClickHouse

The concrete implementation lives in `@noemata/clickhouse` at `packages/clickhouse/src/server/client/storage/clickhouse_unique_storage_table_client.ts`.

Key design decisions:

- **ReplacingMergeTree** with `_version` for deduplication.
- **Append-only writes** — inserts always append; `FINAL` deduplicates on read.
- **Tombstone deletes** — `_deleted UInt8` marks deleted rows.
- **Native columns** — each declared column maps to a ClickHouse column
- **Optimistic table init** — tables are created on demand when an `UNKNOWN_TABLE` error occurs; no proactive DDL checks.
- **Boolean UInt8 ↔ boolean** — `serializeRow`/`deserializeRow` handle the conversion centrally.
- **No JSON in client** — serialization of complex types (JSON objects) is the consumer's responsibility.
- **Sequential upsert detection** — `insert` checks existence before writing to avoid reading back its own row as a false positive.

## Errors

`DBStorageTableError` provides structured error codes:

| Code                 | Meaning                                         |
| -------------------- | ----------------------------------------------- |
| `document_not_found` | No document matches the given keys              |
| `not_initialized`    | The underlying table does not exist             |
| `unknown`            | The table operation failed for any other reason |
