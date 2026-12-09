# Frames store

- Import authored workspace path resolution from `@noemata/frames-store/resolve_workspace_path.ts`.
- Import frame and page file candidates, directory conventions, and path-to-ID conversion from `@noemata/frames-store/get_frame_paths.ts`.
- Use `FramePaths` from `@noemata/frames-store/frame_paths.ts` for read-only path lookup contracts.
- Import secret file normalization and relative reference resolution from `@noemata/frames-store/secret_path.ts`; handle invalid references with `SecretPathError` from `secret_path_error.ts`.
- This package owns authored file paths and references. Its current modules have no runtime dependencies and must not import the frame engine or credential services.
- Document parsing, validation, credential storage, and execution remain in their existing packages.
- Run `pnpm test:run packages/frames-store --reporter=dot` to validate path conventions and reference resolution.
