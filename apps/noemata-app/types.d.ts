declare module '@fastify/vite/plugin' {
  import type { Plugin } from 'vite';

  export interface ViteFastifyOptions {
    /**
     * Treat the project as an SPA and skip building an SSR bundle.
     */
    spa?: boolean;
    /**
     * Custom entry point for the client bundle. Falls back to the detected
     * client module when omitted.
     */
    clientModule?: string;
    /**
     * Emit the generated `vite.config.json` with paths relative to the package
     * root instead of absolute paths.
     */
    useRelativePaths?: boolean;
  }

  export function viteFastify(options?: ViteFastifyOptions): Plugin;

  /**
   * Find the common path prefix shared by all provided paths.
   */
  export function findCommonPath(paths: string[]): string;

  declare const _default: typeof viteFastify;
  export default _default;
}
