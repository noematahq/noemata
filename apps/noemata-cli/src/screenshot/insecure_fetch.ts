/**
 * `fetch` against a local Noemata server, without TLS verification.
 *
 * A locally-managed server terminates TLS with an mkcert or self-signed
 * certificate, which this process has no reason to trust — mkcert's CA is
 * absent on CI, and `self-signed` is untrusted everywhere. The browser is
 * launched with `--ignore-certificate-errors` for the same reason, so every
 * leg of the capture has to agree; a strict `fetch` here fails against a
 * deployment the browser then renders fine.
 *
 * The relaxation is a process-global env var (Node reads it per TLS
 * connection), so it is confined to one place rather than repeated at each call
 * site, and it is restored even when the request throws. Requests issued
 * concurrently by other code would inherit it for the duration, which is why
 * this is used only for the two calls the capture makes to its own server.
 */
export async function insecureFetch(url: string, init: RequestInit): Promise<Response> {
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try {
    return await fetch(url, init);
  } finally {
    if (previous === undefined) {
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    } else {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
    }
  }
}
