# Table

- Import `Table`, `Column`, `Row`, and `Scalar` from their individual `@noemata/table/<module>.ts` modules.
- Use `ops/*.ts` for Arrow-backed in-memory transforms, `value_meta.ts` for column and table metadata, and `table_source.ts` for query provenance.
- Use `@noemata/format/format.ts` for format metadata types and `time_context.ts` for time metadata and column-pointer propagation.
- Keep authored JSON Schema definitions in `@noemata/frames-schema` and query-context construction in `@noemata/frames`. This package must not import either package.
- Run `pnpm test:run packages/table --reporter=dot` to validate values, codecs, serialization, and transforms.
