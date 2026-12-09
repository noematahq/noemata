import { request as httpRequest } from 'node:http';
import { lookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { suppressOutgoingRequestSpans } from '@noemata/telemetry';
import type { WorkflowsConfig } from '@noemata/app-config/config/app/workflows_config.ts';
import type { HTTPTransport } from '@noemata/frames/shared/effects/http_transport.ts';
import { isLoopbackHost } from '@noemata/std/loopback_host.ts';
import { HTTP_BODY_LIMIT } from '@noemata/frames/shared/effects/http_limits.ts';
import { checkRequestSize } from '@noemata/frames/shared/effects/http_request.ts';
import { HTTPEffectError } from '@noemata/frames/shared/effects/http_errors.ts';
import { HTTPDestinationError } from './http_destination_error.ts';
import { isPublicAddress } from './public_address.ts';

const forbiddenHeaders = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'upgrade',
  'trailer',
  'te',
  'expect',
  'proxy-authorization',
  'proxy-connection',
]);

/** Opt-in HTTP transport; sockets use checked DNS answers; HTTPS verifies TLS. */
export function createHTTPTransport(config: WorkflowsConfig['http']): HTTPTransport | null {
  if (!config) {
    return null;
  }
  const hosts = new Set(config.allowed_hosts.map((host) => host.toLowerCase()));
  return async (request, signal) => {
    signal.throwIfAborted();
    const url = new URL(request.url);
    const local = config.allow_localhost === true && isLoopbackHost(url.hostname);
    if (
      url.username ||
      url.password ||
      url.hash ||
      (local
        ? !['https:', 'http:'].includes(url.protocol)
        : url.protocol !== 'https:' ||
          url.port ||
          isIP(url.hostname) ||
          url.hostname.startsWith('[') ||
          !hosts.has(url.hostname))
    ) {
      throw new HTTPDestinationError('host');
    }
    for (const name of request.headers.keys()) {
      if (forbiddenHeaders.has(name)) {
        throw new HTTPDestinationError('headers');
      }
    }
    const headers = new Headers(request.headers);
    headers.set('accept-encoding', 'identity');
    checkRequestSize(url.href, headers, request.body);
    return new Promise((resolve, reject) => {
      // Webhook URLs can contain credentials; suppress generic URL-bearing spans.
      const release = suppressOutgoingRequestSpans(url.origin);
      try {
        const outgoing = (url.protocol === 'http:' ? httpRequest : httpsRequest)(
          url,
          {
            method: request.method,
            headers: Object.fromEntries(headers),
            agent: false,
            rejectUnauthorized: true,
            lookup: local ? loopbackLookup : publicLookup,
            maxHeaderSize: HTTP_BODY_LIMIT,
            signal,
          },
          (response) => {
            const encoding = response.headers['content-encoding'];
            if (encoding && encoding !== 'identity') {
              response.destroy();
              reject(new HTTPDestinationError('encoding'));
              return;
            }
            const pairs: [string, string][] = [];
            for (let index = 0; index < response.rawHeaders.length; index += 2) {
              pairs.push([response.rawHeaders[index], response.rawHeaders[index + 1]]);
            }
            resolve({
              status: response.statusCode ?? 0,
              headers: pairs,
              body: Readable.toWeb(response),
              redirected: false,
            });
          },
        );
        outgoing.on('error', (error) => {
          reject(HTTPDestinationError.is(error) ? error : new HTTPEffectError('transport'));
        });
        outgoing.end(request.body);
      } catch {
        reject(new HTTPEffectError('transport'));
      } finally {
        release();
      }
    });
  };
}

/** Validate the answers supplied to the socket; never perform a second DNS lookup. */
function checkedLookup(accept: (address: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname, { all: true }, (error, addresses) => {
      if (error) {
        callback(new HTTPEffectError('transport'), '', 4);
      } else if (addresses.length === 0 || addresses.some(({ address }) => !accept(address))) {
        callback(new HTTPDestinationError('address'), '', 4);
      } else {
        if (options.all) {
          callback(null, addresses);
        } else {
          callback(null, addresses[0].address, addresses[0].family);
        }
      }
    });
  };
}

const publicLookup = checkedLookup(isPublicAddress);
const loopbackLookup = checkedLookup((address) => isIP(address) !== 0 && isLoopbackHost(address));
