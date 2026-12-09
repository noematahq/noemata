import { oats } from '@noemata/tinyschema/oats';
import { defaultErrorResponses } from '../common/errors.ts';

/** Path the browser posts to; the server registers the same route below. */
export const CLICKHOUSE_PROXY_PATH = '/internal/db/clickhouse/_proxy';

/**
 * Opaque pass-through to the underlying ClickHouse HTTP interface. The request
 * URL, query string, body, and headers are forwarded verbatim — only
 * authentication headers are injected. The response (status, headers, body) is
 * streamed back unchanged. Behaves like CH's native HTTP endpoint, so any
 * client built for CH (the play UI, `clickhouse-client`, drivers, etc.) works
 * against this route by changing only the host.
 *
 * The request body accepts any media type, read as bytes, because that is how
 * ClickHouse reads it: the `content-type` rides along but is never interpreted,
 * so a JSON, text or multipart body all arrive upstream as the same bytes.
 * Enumerating media types here would read as a closed list the route does not
 * enforce. Honouring it on the server takes an encapsulated scope — see
 * `createClickHouseProxyPlugin`.
 */
export const ClickHouseProxySpec = oats.path({
  get: oats.operation({
    responses: oats.responses({
      '200': oats.response({
        content: { ...oats.stream() },
      }),
      ...defaultErrorResponses,
    }),
  }),
  post: oats.operation({
    requestBody: oats.requestBody({
      content: {
        ...oats.any(),
      },
    }),
    responses: oats.responses({
      '200': oats.response({
        content: { ...oats.stream() },
      }),
      ...defaultErrorResponses,
    }),
  }),
});
