import ky, { type KyInstance } from 'ky';
import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';

/** The server answers a sign-in with wrong credentials with 401, and the sign-in page shows that error. */
const SIGN_IN_PATH = '/internal/auth/login';

/**
 * The tab's HTTP client for its requests to the server: `ky` with the tab's
 * hooks. It reports each 401 response to the listeners of
 * {@link onUnauthorized}, except the answer to a sign-in. The server answers
 * 401 when a request has no credentials or ClickHouse rejects them.
 */
export class HTTPClient {
  /** The API client sends through this instance. */
  readonly ky: KyInstance;
  private readonly unauthorized = new Set<() => void>();

  constructor() {
    this.ky = ky.create({
      hooks: {
        afterResponse: [
          (request, _options, response) => {
            if (response.status === 401 && new URL(request.url).pathname !== SIGN_IN_PATH) {
              this.unauthorized.forEach((listener) => listener());
            }
          },
        ],
      },
    });
  }

  /**
   * {@link ky} as a `fetch` function, for a client that takes one, such as the
   * ClickHouse channel's. Like `fetch`, it has no timeout, does not retry, and
   * resolves with an error status.
   */
  readonly fetch: typeof fetch = (input, init) =>
    this.ky(input, { ...init, timeout: false, retry: 0, throwHttpErrors: false });

  /** Calls `listener` on each 401 response that this client reports. */
  onUnauthorized(listener: () => void): Unsubscribe {
    this.unauthorized.add(listener);
    return () => {
      this.unauthorized.delete(listener);
    };
  }
}
