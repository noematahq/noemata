# Secrets

- Import unresolved handles, resolver contracts, and resolution errors from individual `@noemata/secrets/shared/<module>.ts` modules.
- Import credential encryption, storage, and environment resolvers from `@noemata/secrets/server/<module>.ts`. Encryption and storage require Node.js.
- Keep handles unresolved in expression data. Only authorized host effect code may retrieve plaintext through a resolver or credential store.
- Supply an execution lifetime's `AbortSignal` for credential operations. Storage selects an immutable revision within a deployment and local/shared scope.
- Use `@noemata/frames-store/secret_path.ts` for authored secret-path handling. Secret declaration types and schema patterns remain in `@noemata/frames-schema`.
- Keep document parsing, schema validation, and expression compiler adapters in the frame engine. This package must not import `@noemata/frames`.
- Run `pnpm test:run packages/secrets --reporter=dot` to validate encryption, storage, environment resolution, and handle behavior.
