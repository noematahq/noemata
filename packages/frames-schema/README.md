# Frames schema

- Import authored frame, page, block, expression, template, workflow, secret, resource, and override definitions from `@noemata/frames-schema/<module>.ts`.
- Import `serializeSchemaDocuments` from `@noemata/frames-schema/schema_document_set.ts` to emit the complete JSON Schema document set.
- Keep schema registration in the individual modules. Their shared document instances and lazy references preserve recursive definitions across module entry orders.
- Keep rendered `Element*` types, reducers, compiler hooks, stores, and frame execution in `@noemata/frames`.
- Use `@noemata/table` for table values and `@noemata/format/format.ts` for format types. This package must not import `@noemata/frames`.
- Run `pnpm gen:schema` after changing authored definitions. Run `pnpm test:run packages/frames-schema packages/frames --reporter=dot` to validate the schemas and their consumers.
