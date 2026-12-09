/** Packages left external by the server and CLI bundles. Each must remain a direct dependency of its app. */
export const UNBUNDLABLE_PACKAGES: Readonly<Record<string, string>> = {
  '@anthropic-ai/claude-agent-sdk':
    "its license (Anthropic's Commercial Terms) does not permit redistribution, so the published package must not contain its code; npm installs it from the registry",
  '@earendil-works/pi-coding-agent':
    'loads package resources and extension modules relative to its installed directory',
  '@parcel/watcher':
    'native addon — its platform `.node` binary is loaded in-process and cannot resolve from inside a bundle',
  'sodium-native': 'native addon behind `@fastify/secure-session` — same platform-binary problem',
  '@grpc/grpc-js': 'locates its bundled `.proto` files relative to `__dirname`',
  pino: "its `thread-stream` resolves the transport worker with `join(__dirname, 'lib', 'worker.js')`",
  'pino-pretty':
    "pino loads it in a worker thread via `createRequire(...).resolve()`. Esbuild cannot follow it as a static import. Keep it external and declare it in `build_cli.ts`'s `RUNTIME_RESOLVED_DEPS`.",
};

/** Checks for an own package entry, including names such as `constructor`. */
export function isUnbundlable(packageName: string): boolean {
  return Object.hasOwn(UNBUNDLABLE_PACKAGES, packageName);
}
