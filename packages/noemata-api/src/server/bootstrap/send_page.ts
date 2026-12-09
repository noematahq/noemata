import { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';
import { BOOTSTRAP_DATA_KEY, type BootstrapData } from '../../shared/bootstrap/bootstrap_data.ts';
import { APP_SHELL_CACHE_CONTROL } from './app_shell_cache_control.ts';

/**
 * Allows pages to be framed only by the app's own origin. This prevents other
 * sites from overlaying controls and collecting clicks.
 */
const FRAME_ANCESTORS_POLICY = "frame-ancestors 'self'";

/**
 * Sends `shell` as a page that contains the bootstrap data. The part of the
 * shell before `</body>` is sent at once, so the browser can fetch the scripts
 * and stylesheets of the shell while `bootstrap` resolves. The bootstrap
 * `<script>` and the rest of the shell are sent after that. The app's entry is
 * a module script, which runs after the document is parsed, and so after the
 * bootstrap `<script>`.
 *
 * `bootstrap` must not reject, because part of the response has already been
 * sent when it resolves.
 */
export function sendPage(
  reply: FastifyReply,
  shell: string,
  bootstrap: Promise<BootstrapData>,
): FastifyReply {
  const end = shell.lastIndexOf('</body>');
  const head = end === -1 ? shell : shell.slice(0, end);
  const tail = end === -1 ? '' : shell.slice(end);
  async function* page() {
    yield head;
    yield bootstrapScript(await bootstrap);
    yield tail;
  }
  return reply
    .type('text/html; charset=utf-8')
    .header('cache-control', APP_SHELL_CACHE_CONTROL)
    .header('content-security-policy', FRAME_ANCESTORS_POLICY)
    .header('x-frame-options', 'SAMEORIGIN')
    .send(Readable.from(page()));
}

/** Returns the `<script>` that sets the bootstrap data. `<` and `>` are escaped, so a value in the data cannot close the script. */
export function bootstrapScript(data: BootstrapData): string {
  const serialized = JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<script>window.${BOOTSTRAP_DATA_KEY}=${serialized}</script>`;
}
