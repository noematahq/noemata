// Ambient module declarations for the untyped specifiers monaco_setup.ts imports.

// Vite resolves a `?worker` import suffix to a Worker constructor (see the
// `monaco-editor/esm/.../*.worker?worker` imports in monaco_setup.ts). This
// mirrors the relevant slice of `vite/client`'s ambient types, declared locally
// so the editor package doesn't need Vite as a type dependency.
declare module '*?worker' {
  const workerConstructor: { new (options?: { name?: string }): Worker };
  export default workerConstructor;
}

// `edcore.main` is the editor core (the editor API plus its feature
// contributions). It ships no `.d.ts` — only `editor.api` does — but it
// re-exports `editor.api`, so describe it as that re-export. Importing it for
// its side effects registers the contributions on the shared API instance.
declare module 'monaco-editor/esm/vs/editor/edcore.main' {
  export * from 'monaco-editor/esm/vs/editor/editor.api';
}
